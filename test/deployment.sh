#!/usr/bin/env bash
# Exercise release.sh without a Docker daemon, AWS account, network access or sleeps.
set -euo pipefail
release="$(pwd)/infra/release.sh"
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
mkdir infra
printf 'sample' > infra/socket.zip
export PATH="$sandbox:$PATH"
export GITHUB_SHA=1234567890123456789012345678901234567890
export DEPLOY_ROLE=arn:aws:iam::111111111111:role/cocos-prod-github
export GITHUB_REF=refs/heads/main

cat >docker <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> calls
if [[ $1 == login ]]; then cat >/dev/null; fi
if [[ $1 == image ]]; then
  if [[ $SCENARIO == mismatch && $3 == *@* ]]; then echo wrong; else echo id; fi
fi
STUB

cat >aws <<'STUB'
#!/usr/bin/env bash
set -eu
echo "$*" >>calls
prefix=arn:aws:ecs:us-east-1:111111111111:task-definition/cocos-prod
case "$1 $2" in
  "sts get-caller-identity") echo 111111111111 ;;
  "ecr get-login-password") echo dummy ;;
  "ecr describe-images")
    if [[ $SCENARIO == success && $* != *--query* ]]; then exit 1; fi
    printf 'sha256:%064d\n' 0 ;;
  "ecs list-services")
    if [[ $SCENARIO == missing ]]; then echo '{"serviceArns":["read","market","execution"]}'
    else echo '{"serviceArns":["read","execution","trading"]}'; fi ;;
  "ecs describe-services")
    echo '{"failures":[],"services":['
    for name in read execution trading; do
      if [[ -e "changed-$name" ]]; then revision=2; else revision=1; fi
      if [[ $SCENARIO == drift && $revision == 2 && $name == trading ]]; then revision=3; fi
      if [[ $name != read ]]; then echo ','; fi
      task="$prefix-$name:$revision"
      echo "{\"serviceName\":\"$name\",\"networkConfiguration\":{},\"status\":\"ACTIVE\",
        \"currentServiceDeployment\":\"$name/$revision\",\"desiredCount\":1,\"pendingCount\":0,\"runningCount\":1,
        \"taskDefinition\":\"$task\",\"deployments\":[{\"taskDefinition\":\"$task\"}]}"
    done
    echo ']}' ;;
  "ecs describe-task-definition")
    echo '{"revision":1,"containerDefinitions":[{"name":"sidecar","image":"keep"},{"name":"backend","image":"old"}]}' ;;
  "ecs register-task-definition")
    file=${4#file://}
    jq -e 'has("revision") == false and .containerDefinitions[0].image=="keep" and (.containerDefinitions[1].image|contains("@sha256:"))' "$file" >/dev/null
    echo "$prefix-$(basename "$file" .json):2" ;;
  "ecs run-task") echo '{"tasks":[{"taskArn":"task"}],"failures":[]}' ;;
  "ecs wait") ;;
  "ecs describe-tasks")
    code=0
    if [[ $SCENARIO == migration ]]; then code=1; fi
    echo "{\"failures\":[],\"tasks\":[{\"containers\":[{\"name\":\"backend\",\"exitCode\":$code}]}]}" ;;
  "ecs update-service")
    if [[ $SCENARIO == partial && $6 == trading ]]; then exit 1; fi
    touch "changed-$6" ;;
  "ecs describe-service-deployments")
    status=SUCCESSFUL
    if [[ $SCENARIO == partial && $4 == execution/* ]]; then status=IN_PROGRESS; fi
    if [[ $SCENARIO == rollback && $4 == trading/* ]]; then status=ROLLBACK_IN_PROGRESS; fi
    if [[ $SCENARIO == success && ! -f baking ]]; then touch baking; status=IN_PROGRESS; fi
    echo "{\"failures\":[],\"serviceDeployments\":[{\"status\":\"$status\"}]}" ;;
  "ecs stop-service-deployment") ;;
  "lambda update-function-code") [[ $SCENARIO != function ]] ;;
  "lambda wait") [[ $3 == function-updated ]] ;;
  "lambda get-function-configuration")
    if [[ $6 == RevisionId ]]; then echo initial; else openssl dgst -sha256 -binary infra/socket.zip | openssl base64 -A; fi ;;
  *) echo "unhandled mock: $*" >&2; exit 1 ;;
esac
STUB
printf '#!/bin/sh\necho wait >>calls\n' >sleep
chmod +x aws docker sleep

run_case() {
  export SCENARIO=$1
  rm -f changed-* baking
  : >calls
  if bash "$release" >output 2>&1; then
    [[ $1 == success ]] || { cat output; exit 1; }
  else
    [[ $1 != success ]] || { cat output; exit 1; }
  fi
  if grep -q 'unhandled mock' output; then cat output; exit 1; fi
}
run_case success
grep -q '^docker push ' calls
grep -q '^wait$' calls
grep -q '^lambda update-function-code .*--revision-id initial' calls
grep -q 'Verified .* across 3 services' output
GITHUB_REF=refs/heads/feature run_case unsupported
[[ ! -s calls ]]
GITHUB_REF=refs/heads/dev run_case account
[[ $(wc -l <calls) -eq 1 ]]
run_case mismatch
grep -q 'differs from tested artifact' output
run_case missing
[[ $(grep -c '^ecs run-task' calls) -eq 0 ]]
run_case migration
grep -q '^ecs describe-tasks' calls
[[ $(grep -c '^ecs update-service' calls) -eq 0 ]]
run_case partial
grep -q '^ecs stop-service-deployment .*execution/2 --stop-type ROLLBACK' calls
grep -q '^ecs update-service .*read:1 ' calls
run_case rollback
grep -q 'ROLLBACK_IN_PROGRESS' output
[[ $(grep -c '^lambda update-function-code' calls) -eq 0 ]]
run_case drift
grep -q 'wrong revision' output
[[ $(grep -c '^ecs update-service .*trading:1 ' calls) -eq 0 ]]
run_case function
[[ $(grep -c '^ecs update-service .*:1 ' calls) -eq 3 ]]
echo 'PASS · deployment, branch and role checks, image integrity, missing service, migration, rollback, revision drift and Lambda failure'
