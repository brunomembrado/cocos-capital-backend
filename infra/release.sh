#!/usr/bin/env bash
# Inputs are the image verified by E2E and the matching socket bundle from this run.
set -euo pipefail
export AWS_PAGER="" AWS_DEFAULT_OUTPUT=json
fail() { echo "Release failed: $*" >&2; exit 1; }
case "${GITHUB_REF:-}" in
  refs/heads/main) cluster=cocos-prod ;;
  refs/heads/dev) cluster=cocos-dev ;;
  *) fail "unsupported branch" ;;
esac
[[ ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ ]] || fail "missing commit"
account=$(aws sts get-caller-identity --query Account --output text)
[[ $account =~ ^[0-9]{12}$ && $DEPLOY_ROLE == "arn:aws:iam::$account:role/$cluster-github" ]] || fail "role or account mismatch"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export DOCKER_CONFIG="$work/docker"
mkdir -p "$DOCKER_CONFIG"
registry="$account.dkr.ecr.us-east-1.amazonaws.com"
repo="$registry/$cluster"
socket="$cluster-socket"
candidate=$(docker image inspect cocos-backend:local --format '{{.Id}}')
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
if ! aws ecr describe-images --repository-name "$cluster" --image-ids "imageTag=$GITHUB_SHA" >/dev/null 2>&1; then
  docker tag cocos-backend:local "$repo:$GITHUB_SHA"
  docker push "$repo:$GITHUB_SHA"
fi
digest=$(aws ecr describe-images --repository-name "$cluster" --image-ids "imageTag=$GITHUB_SHA" --query 'imageDetails[0].imageDigest' --output text)
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || fail "invalid ECR digest"
image="$repo@$digest"
# A rerun must never deploy different bytes from a previous build of the same commit.
docker pull --platform linux/amd64 "$image"
[[ $(docker image inspect "$image" --format '{{.Id}}') == "$candidate" ]] || fail "ECR image differs from tested artifact"
echo "Deploying $image to $cluster"

register_revision() {
  aws ecs describe-task-definition --task-definition "$cluster-$1" --query taskDefinition |
    jq -e --arg image "$image" '
      select([.containerDefinitions[] | select(.name == "backend")] | length == 1)
      | del(.taskDefinitionArn,.revision,.status,.requiresAttributes,.compatibilities,.registeredAt,.registeredBy,.deregisteredAt)
      | (.containerDefinitions[] | select(.name == "backend" or .name == "venue").image) = $image' > "$work/$1.json"
  aws ecs register-task-definition --cli-input-json "file://$work/$1.json" --query taskDefinition.taskDefinitionArn --output text
}

# Always deploy the complete cluster from a stable baseline. Never guess partial service lists.
aws ecs list-services --cluster "$cluster" | jq -er '
  [.serviceArns[] | split("/")[-1]] as $names
  | select((["read","trading","execution"] - $names) == [])
  | select(($names - ["read","trading","execution","market","simulator"]) == [])
  | $names[]' > "$work/names"
services=()
while IFS= read -r service; do services+=("$service"); done < "$work/names"
read_services() {
  aws ecs describe-services --cluster "$cluster" --services "${services[@]}" |
    jq -e --argjson n "${#services[@]}" 'select(.failures==[] and (.services|length)==$n)
      | .services | map({key:.serviceName,value:.}) | from_entries'
}
read_services > "$work/prior"
jq -e 'all(.[]; .status=="ACTIVE" and .desiredCount>0 and .runningCount==.desiredCount
    and (.deployments|length)==1 and .pendingCount==0 and .currentServiceDeployment!=null)' "$work/prior" >/dev/null ||
  fail "cluster not stable or AWS CLI missing currentServiceDeployment"
network=$(jq -ec '.read.networkConfiguration' "$work/prior")
lambda_revision=$(aws lambda get-function-configuration --function-name "$socket" --query RevisionId --output text)
for service in "${services[@]}" migrate; do
  register_revision "$service" > "$work/$service.arn"
  [[ $(<"$work/$service.arn") == "arn:aws:ecs:us-east-1:$account:task-definition/$cluster-$service:"* ]] || fail "unexpected revision"
done
task=$(aws ecs run-task --cluster "$cluster" --task-definition "$(<"$work/migrate.arn")" --launch-type FARGATE \
  --network-configuration "$network" | jq -er 'select(.failures==[]) | .tasks[0].taskArn')
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
aws ecs describe-tasks --cluster "$cluster" --tasks "$task" |
  jq -e '.failures==[] and any(.tasks[0].containers[]; .name=="backend" and .exitCode==0)' >/dev/null ||
  fail "migration failed"

# ECS handles automatic rollback of the failed service. Restore its peers, only if
# they still run our revision. Keep the expand-only database migration in place.
rollback() {
  trap - EXIT INT TERM
  set +e
  echo "Restoring ECS deployment group" >&2
  if read_services > "$work/current"; then
    while IFS= read -r service; do
      jq -e --arg s "$service" --arg rev "$(<"$work/$service.arn")" '.[$s].taskDefinition==$rev' "$work/current" >/dev/null || continue
      deployment=$(jq -er --arg s "$service" '.[$s].currentServiceDeployment' "$work/current") || continue
      status=$(aws ecs describe-service-deployments --service-deployment-arns "$deployment" |
        jq -er '.serviceDeployments[0].status') || continue
      case "$status" in
        PENDING|IN_PROGRESS)
          aws ecs stop-service-deployment --service-deployment-arn "$deployment" --stop-type ROLLBACK >&2 ;;
        SUCCESSFUL)
          previous=$(jq -er --arg s "$service" '.[$s].taskDefinition' "$work/prior") || continue
          aws ecs update-service --cluster "$cluster" --service "$service" --task-definition "$previous" --query service.serviceName >&2 ;;
      esac
    done < "$work/started"
  fi
  echo "Rollback requested. Verify all services in $cluster before retrying." >&2
  rm -rf "$work"
  exit 1
}

trap rollback EXIT INT TERM
for service in "${services[@]}"; do
  echo "$service" >> "$work/started"
  aws ecs update-service --cluster "$cluster" --service "$service" --task-definition "$(<"$work/$service.arn")" --query service.serviceName
done
# rolloutState alone does not cover native blue/green's traffic shift or bake window.
for attempt in {1..120}; do
  read_services > "$work/current"
  ready=true
  for service in "${services[@]}"; do
    prior=$(jq -r --arg s "$service" '.[$s].currentServiceDeployment' "$work/prior")
    deployment=$(jq -er --arg s "$service" '.[$s].currentServiceDeployment' "$work/current")
    if [[ $deployment == "$prior" ]]; then ready=false; continue; fi
    status=$(aws ecs describe-service-deployments --service-deployment-arns "$deployment" |
      jq -er 'select(.failures==[]) | .serviceDeployments[0].status')
    case "$status" in
      PENDING|IN_PROGRESS) ready=false ;;
      SUCCESSFUL)
        jq -e --arg s "$service" --arg rev "$(<"$work/$service.arn")" '
          .[$s] | .taskDefinition==$rev and .runningCount==.desiredCount and .pendingCount==0
          and (.deployments|length)==1 and .deployments[0].taskDefinition==$rev' "$work/current" >/dev/null ||
          fail "$service stabilized on the wrong revision or is not healthy" ;;
      *) fail "$service deployment entered $status" ;;
    esac
  done
  if [[ $ready == true ]]; then break; fi
  echo "Waiting for deployment $attempt/120"
  sleep 15
done
[[ $ready == true ]] || fail "ECS deployment timeout"

# Switch the backward-compatible socket handler last. Refuse concurrent edits.
hash=$(openssl dgst -sha256 -binary infra/socket.zip | openssl base64 -A)
aws lambda update-function-code --function-name "$socket" --revision-id "$lambda_revision" --zip-file fileb://infra/socket.zip --query LastUpdateStatus
aws lambda wait function-updated --function-name "$socket"
[[ $(aws lambda get-function-configuration --function-name "$socket" --query CodeSha256 --output text) == "$hash" ]] ||
  fail "unexpected WebSocket bundle digest"
trap - EXIT INT TERM
rm -rf "$work"
echo "Verified $image across ${#services[@]} services and Lambda package $hash"
