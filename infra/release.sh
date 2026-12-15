#!/usr/bin/env bash
set -euo pipefail
case "${GITHUB_REF:-}" in
  refs/heads/main) cluster=cocos-prod ;;
  refs/heads/dev) cluster=cocos-dev ;;
  *) exit 2 ;;
esac
export AWS_PAGER=""
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.us-east-1.amazonaws.com"
repo="$registry/$cluster"
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
if ! aws ecr describe-images --repository-name "$cluster" --image-ids "imageTag=$GITHUB_SHA" >/dev/null 2>&1; then
  docker build --platform linux/amd64 -t "$repo:$GITHUB_SHA" .
  docker push "$repo:$GITHUB_SHA"
fi
digest=$(aws ecr describe-images --repository-name "$cluster" --image-ids "imageTag=$GITHUB_SHA" --query 'imageDetails[0].imageDigest' --output text)
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
image="$repo@$digest"
register_revision() {
  aws ecs describe-task-definition --task-definition "$cluster-$1" --query taskDefinition |
    jq --arg image "$image" 'del(.taskDefinitionArn,.revision,.status,.requiresAttributes,.compatibilities,.registeredAt,.registeredBy,.deregisteredAt) | .containerDefinitions[0].image=$image' > "$work/$1.json"
  aws ecs register-task-definition --cli-input-json "file://$work/$1.json" --query taskDefinition.taskDefinitionArn --output text
}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
network=$(aws ecs describe-services --cluster "$cluster" --services read --query 'services[0].networkConfiguration' --output json)
migration=$(register_revision migrate)
task=$(aws ecs run-task --cluster "$cluster" --task-definition "$migration" --launch-type FARGATE --network-configuration "$network" --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
[[ $(aws ecs describe-tasks --cluster "$cluster" --tasks "$task" --query 'tasks[0].containers[0].exitCode' --output text) == 0 ]]
aws lambda update-function-code --function-name "$cluster-socket" --zip-file fileb://infra/socket.zip --query LastUpdateStatus
aws lambda wait function-updated-v2 --function-name "$cluster-socket"
mapfile -t services < <(aws ecs list-services --cluster "$cluster" --output json | jq -r '.serviceArns[]|split("/")[-1]')
(( ${#services[@]} >= 3 ))
declare -A revisions
for service in "${services[@]}"; do
  revisions[$service]=$(register_revision "$service")
done
for service in "${services[@]}"; do
  aws ecs update-service --cluster "$cluster" --service "$service" --task-definition "${revisions[$service]}" --query service.serviceName
done
for attempt in {1..120}; do
  aws ecs describe-services --cluster "$cluster" --services "${services[@]}" > "$work/state"
  jq -e '.failures==[] and all(.services[].deployments[]; .rolloutState!="FAILED")' "$work/state" >/dev/null || exit 1
  if jq -e 'all(.services[]; (.deployments|length)==1 and .runningCount==.desiredCount and .deployments[0].rolloutState=="COMPLETED")' "$work/state" >/dev/null; then
    for service in "${services[@]}"; do
      jq -e --arg name "$service" --arg arn "${revisions[$service]}" 'any(.services[]; .serviceName==$name and .taskDefinition==$arn)' "$work/state" >/dev/null
    done
    exit 0
  fi
  sleep 15
done
echo 'Deployment did not stabilize in 30 minutes' >&2
exit 1
