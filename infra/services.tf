variable "image_digest" {
  type = string
  validation {
    condition     = can(regex("^sha256:[0-9a-f]{64}$", var.image_digest))
    error_message = "Specify an immutable digest."
  }
}
variable "simulate" {
  type    = bool
  default = false
}
locals {
  apis     = toset(["read", "trading"])
  services = setunion(local.apis, toset(["execution"]), local.prod ? toset([]) : toset(["market"]), var.simulate ? toset(["simulator"]) : toset([]))
}
resource "aws_lb" "internal" {
  name            = local.name
  internal        = true
  subnets         = local.private
  security_groups = [aws_security_group.sg["alb"].id]
}
resource "aws_lb_target_group" "api" {
  for_each             = toset(["read-blue", "read-green", "trading-blue", "trading-green"])
  name                 = "${local.name}-${each.key}"
  vpc_id               = aws_vpc.main.id
  protocol             = "HTTP"
  port                 = 3000
  target_type          = "ip"
  deregistration_delay = 30
  health_check {
    path              = "/health"
    interval          = 10
    healthy_threshold = 2
  }
}
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.internal.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "route" {
  for_each     = local.apis
  listener_arn = aws_lb_listener.http.arn
  priority     = each.key == "read" ? 20 : 10
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api["${each.key}-blue"].arn
  }
  condition {
    path_pattern { values = each.key == "read" ? ["/api/*"] : ["/api/*/orders", "/api/*/orders/*/cancel"] }
  }
  dynamic "condition" {
    for_each = each.key == "trading" ? [1] : []
    content {
      http_request_method { values = ["POST"] }
    }
  }
  lifecycle { ignore_changes = [action] }
}
resource "aws_ecs_cluster" "app" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}
resource "aws_iam_role" "roles" {
  for_each           = toset(["elb", "pull", "app", "jobs", "socket"])
  name               = "${local.name}-${each.key}"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = each.key == "elb" ? "ecs.amazonaws.com" : each.key == "socket" ? "lambda.amazonaws.com" : "ecs-tasks.amazonaws.com" } }] })
}
resource "aws_iam_role_policy_attachment" "managed" {
  for_each   = { elb = "AmazonECSInfrastructureRolePolicyForLoadBalancers", pull = "service-role/AmazonECSTaskExecutionRolePolicy", socket = "service-role/AWSLambdaVPCAccessExecutionRole" }
  role       = aws_iam_role.roles[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/${each.value}"
}
resource "aws_iam_role_policy" "credentials" {
  for_each = toset(["socket", "pull"])
  role     = aws_iam_role.roles[each.key].id
  policy   = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = each.key == "pull" ? [aws_rds_cluster.db.master_user_secret[0].secret_arn, aws_secretsmanager_secret.runtime.arn] : [aws_secretsmanager_secret.runtime.arn] }] })
}
resource "aws_secretsmanager_secret" "runtime" {
  name = "${local.name}/runtime"
}
resource "aws_iam_role_policy" "jobs" {
  role   = aws_iam_role.roles["jobs"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = ["sqs:SendMessage", "sqs:ReceiveMessage", "sqs:DeleteMessage"], Resource = aws_sqs_queue.events.arn }, { Effect = "Allow", Action = "execute-api:ManageConnections", Resource = "${aws_apigatewayv2_api.ws.execution_arn}/*/POST/@connections/*" }] })
}
resource "aws_ecs_task_definition" "task" {
  for_each                 = setunion(local.services, toset(["migrate"]))
  family                   = "${local.name}-${each.key}"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.roles["pull"].arn
  task_role_arn            = aws_iam_role.roles[contains(["market", "execution"], each.key) ? "jobs" : "app"].arn
  container_definitions = jsonencode([{
    name         = "backend", image = "${aws_ecr_repository.app.repository_url}@${var.image_digest}", essential = true, readonlyRootFilesystem = true,
    command      = each.key == "migrate" ? ["node", "db/migrate.cjs"] : ["node", "dist/main.js"],
    portMappings = contains(local.apis, each.key) ? [{ containerPort = 3000, protocol = "tcp" }] : [],
    environment = [for k, v in {
      NODE_OPTIONS      = var.otel_endpoint == "" ? "" : "--require=/app/dist/telemetry.js",
      OTEL_SERVICE_NAME = each.key, OTEL_EXPORTER_OTLP_ENDPOINT = var.otel_endpoint, OTEL_EXPORTER_OTLP_PROTOCOL = "http/protobuf",
      ROLE              = each.key, NODE_ENV = "production", PGHOST = aws_rds_cluster.db.endpoint, PGDATABASE = "cocos", PGUSER = each.key == "migrate" ? "migrator" : "runtime",
      PGSSLMODE         = "verify-full", NODE_EXTRA_CA_CERTS = "/app/rds.pem",
      READER_HOST       = aws_rds_cluster.db.reader_endpoint, CACHE_HOST = aws_elasticache_serverless_cache.cache.endpoint[0].address, CACHE_TLS = "true",
      ISSUER            = "https://${aws_cognito_user_pool.pool.endpoint}", CLIENT_ID = aws_cognito_user_pool_client.client.id, QUEUE = aws_sqs_queue.events.url,
      WS_ENDPOINT       = "https://${aws_apigatewayv2_api.ws.id}.execute-api.us-east-1.amazonaws.com/${var.environment}"
    } : { name = k, value = v }],
    secrets          = concat([{ name = "PGPASSWORD", valueFrom = each.key == "migrate" ? "${aws_rds_cluster.db.master_user_secret[0].secret_arn}:password::" : "${aws_secretsmanager_secret.runtime.arn}:password::" }], each.key == "migrate" ? [{ name = "APP_PASSWORD", valueFrom = "${aws_secretsmanager_secret.runtime.arn}:password::" }] : []),
    logConfiguration = { logDriver = "awslogs", options = { "awslogs-region" = "us-east-1", "awslogs-group" = aws_cloudwatch_log_group.logs.name, "awslogs-stream-prefix" = each.key } }
  }])
}
resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "${local.name}-5xx"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  dimensions          = { LoadBalancer = aws_lb.internal.arn_suffix }
  statistic           = "Sum"
  period              = 60
  threshold           = 5
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
}
resource "aws_ecs_service" "service" {
  for_each        = local.services
  name            = each.key
  cluster         = aws_ecs_cluster.app.id
  task_definition = aws_ecs_task_definition.task[each.key].arn
  launch_type     = "FARGATE"
  desired_count   = local.prod && contains(local.apis, each.key) ? 2 : 1
  network_configuration {
    subnets         = local.private
    security_groups = [aws_security_group.sg["ecs"].id]
  }
  deployment_configuration {
    strategy             = contains(local.apis, each.key) ? "BLUE_GREEN" : "ROLLING"
    bake_time_in_minutes = contains(local.apis, each.key) ? 10 : null
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  alarms {
    alarm_names = [aws_cloudwatch_metric_alarm.errors.alarm_name]
    enable      = true
    rollback    = true
  }
  dynamic "load_balancer" {
    for_each = contains(local.apis, each.key) ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.api["${each.key}-blue"].arn
      container_name   = "backend"
      container_port   = 3000
      advanced_configuration {
        alternate_target_group_arn = aws_lb_target_group.api["${each.key}-green"].arn
        production_listener_rule   = aws_lb_listener_rule.route[each.key].arn
        role_arn                   = aws_iam_role.roles["elb"].arn
      }
    }
  }
  lifecycle { ignore_changes = [desired_count, task_definition, load_balancer] }
  depends_on = [aws_iam_role_policy_attachment.managed, aws_iam_role_policy.credentials, aws_rds_cluster_instance.node]
}
resource "aws_appautoscaling_target" "scale" {
  for_each           = setsubtract(local.services, toset(["market", "simulator"]))
  resource_id        = "service/${local.name}/${aws_ecs_service.service[each.key].name}"
  min_capacity       = local.prod && contains(local.apis, each.key) ? 2 : 1
  max_capacity       = local.prod ? 10 : 3
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}
resource "aws_appautoscaling_policy" "cpu" {
  for_each           = aws_appautoscaling_target.scale
  name               = "${local.name}-${each.key}"
  resource_id        = each.value.resource_id
  scalable_dimension = each.value.scalable_dimension
  service_namespace  = "ecs"
  policy_type        = "TargetTrackingScaling"
  target_tracking_scaling_policy_configuration {
    target_value = 60
    predefined_metric_specification { predefined_metric_type = "ECSServiceAverageCPUUtilization" }
  }
}
variable "otel_endpoint" {
  type        = string
  default     = ""
  description = "Private OTLP/HTTP collector endpoint. Empty disables export."
}
