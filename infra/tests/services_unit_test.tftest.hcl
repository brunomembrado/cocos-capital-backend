mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b"] }
  }
}

variables {
  account                  = "123456789012"
  environment              = "dev"
  server_certificate_arn   = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111"
  client_ca_arn            = "arn:aws:acm:us-east-1:123456789012:certificate/22222222-2222-2222-2222-222222222222"
  github_oidc_provider_arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
  github_repository_id     = "1498198105"
  google_secret_name       = "example/google"
  google_client_id         = "example.apps.googleusercontent.com"
  callback_url             = "https://example.org/auth"
  image_digest             = "sha256:0000000000000000000000000000000000000000000000000000000000000000"
}

run "bootstrap_before_serving" {
  command = plan
  variables { start_services = false }
  assert {
    condition     = length(aws_ecs_service.service) == 0 && length(aws_appautoscaling_target.scale) == 0 && contains(keys(aws_ecs_task_definition.task), "migrate")
    error_message = "Bootstrap must prepare migrations before starting the application."
  }
}

run "dev_with_simulator" {
  command = plan
  variables { simulate = true }
  assert {
    condition     = length(aws_secretsmanager_secret.runtime) == 6 && length(aws_ecs_service.service) == 5 && length(aws_lb_target_group.api) == 4
    error_message = "Dev requires separate credentials, a simulator, a quote importer, and two target groups per API."
  }
}

run "production" {
  command = plan
  variables {
    environment         = "prod"
    gateway_access_logs = true
  }
  assert {
    condition     = length(aws_rds_cluster_instance.node) == 2 && alltrue([for db in aws_rds_cluster_instance.node : !db.publicly_accessible]) && aws_rds_cluster.db.storage_encrypted && aws_rds_cluster.db.deletion_protection
    error_message = "Production requires private replicated storage and deletion protection."
  }
  assert {
    condition     = toset(keys(aws_ecs_service.service)) == toset(["read", "trading", "execution"]) && alltrue([for api in ["read", "trading"] : aws_appautoscaling_target.scale[api].min_capacity >= 2 && one(aws_ecs_service.service[api].deployment_configuration).strategy == "BLUE_GREEN"])
    error_message = "Production requires both APIs to use blue/green with at least two tasks. Demo workers must be absent."
  }
  assert {
    condition     = length(aws_api_gateway_stage.stage.access_log_settings) == 1 && length(aws_cloudwatch_metric_alarm.audit) == 2
    error_message = "Monitor discrepancies, missed audits and public HTTP requests."
  }
}

run "reject_image_tags" {
  command = plan
  variables { image_digest = "latest" }
  expect_failures = [var.image_digest]
}
