# The regional API Gateway CloudWatch role belongs to the account owner.
# Do not take over the shared aws_api_gateway_account resource.
variable "gateway_access_logs" {
  description = "Enable after configuring the regional API Gateway CloudWatch role."
  type        = bool
  default     = false
}

variable "alarm_topic_arn" {
  description = "Optional pre-existing SNS topic for operational notifications."
  type        = string
  default     = ""
}

locals {
  alarm_targets = var.alarm_topic_arn == "" ? [] : [var.alarm_topic_arn]
  telemetry     = "Cocos/${var.environment}"
}

resource "aws_cloudwatch_log_metric_filter" "audit" {
  name           = "${local.name}-audit"
  log_group_name = aws_cloudwatch_log_group.logs.name
  pattern        = "{ $.event = \"ledger.audit\" && $.audit >= 0 }"
  metric_transformation {
    name      = "LedgerDiscrepancies"
    namespace = local.telemetry
    value     = "$.audit"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_log_metric_filter" "duration" {
  name           = "${local.name}-request-duration"
  log_group_name = aws_cloudwatch_log_group.logs.name
  pattern        = "{ $.event = \"http.request\" && $.service = * && $.durationMs >= 0 }"
  metric_transformation {
    name       = "Duration"
    namespace  = local.telemetry
    value      = "$.durationMs"
    unit       = "Milliseconds"
    dimensions = { Service = "$.service" }
  }
}

resource "aws_cloudwatch_metric_alarm" "audit" {
  for_each            = var.start_services ? toset(["discrepancy", "missing"]) : toset([])
  alarm_name          = "${local.name}-audit-${each.key}"
  namespace           = local.telemetry
  metric_name         = "LedgerDiscrepancies"
  statistic           = each.key == "missing" ? "SampleCount" : "Maximum"
  period              = 60
  threshold           = 1
  evaluation_periods  = each.key == "missing" ? 3 : 1
  comparison_operator = each.key == "missing" ? "LessThanThreshold" : "GreaterThanOrEqualToThreshold"
  treat_missing_data  = each.key == "missing" ? "breaching" : "notBreaching"
  alarm_actions       = local.alarm_targets
}

resource "aws_cloudwatch_metric_alarm" "latency" {
  for_each            = local.apis
  alarm_name          = "${local.name}-${each.key}-latency"
  namespace           = local.telemetry
  metric_name         = "Duration"
  dimensions          = { Service = each.key }
  extended_statistic  = "p95"
  period              = 60
  threshold           = 500
  evaluation_periods  = 3
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_targets
}

resource "aws_cloudwatch_metric_alarm" "dlq" {
  alarm_name          = "${local.name}-dlq"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dlq.name }
  statistic           = "Maximum"
  period              = 60
  threshold           = 1
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_targets
}

resource "aws_cloudwatch_metric_alarm" "capacity" {
  count               = length(aws_rds_cluster_instance.node)
  alarm_name          = "${local.name}-capacity-${count.index}"
  namespace           = "AWS/RDS"
  metric_name         = "ACUUtilization"
  dimensions          = { DBInstanceIdentifier = aws_rds_cluster_instance.node[count.index].identifier }
  statistic           = "Average"
  period              = 60
  threshold           = 90
  evaluation_periods  = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_targets
}
