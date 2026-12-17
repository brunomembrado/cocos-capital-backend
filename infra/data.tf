resource "aws_db_subnet_group" "db" {
  name       = local.name
  subnet_ids = local.private
}
resource "aws_rds_cluster" "db" {
  cluster_identifier          = local.name
  engine                      = "aurora-postgresql"
  engine_version              = "17"
  database_name               = "cocos"
  master_username             = "migrator"
  manage_master_user_password = true
  storage_encrypted           = true
  backup_retention_period     = local.prod ? 14 : 3
  deletion_protection         = local.prod
  final_snapshot_identifier   = "${local.name}-final"
  db_subnet_group_name        = aws_db_subnet_group.db.name
  vpc_security_group_ids      = [aws_security_group.sg["db"].id]
  serverlessv2_scaling_configuration {
    min_capacity = local.prod ? 2 : 0.5
    max_capacity = local.prod ? 32 : 4
  }
}
resource "aws_rds_cluster_instance" "node" {
  count                        = local.prod ? 2 : 1
  cluster_identifier           = aws_rds_cluster.db.id
  instance_class               = "db.serverless"
  identifier                   = "${local.name}-${count.index}"
  engine                       = aws_rds_cluster.db.engine
  engine_version               = aws_rds_cluster.db.engine_version
  publicly_accessible          = false
  performance_insights_enabled = true
}
resource "aws_elasticache_serverless_cache" "cache" {
  name               = local.name
  engine             = "valkey"
  subnet_ids         = local.private
  security_group_ids = [aws_security_group.sg["cache"].id]
}
resource "aws_sqs_queue" "dlq" {
  name                      = "${local.name}-dlq.fifo"
  fifo_queue                = true
  sqs_managed_sse_enabled   = true
  message_retention_seconds = 1209600
}
resource "aws_sqs_queue" "events" {
  name                    = "${local.name}.fifo"
  fifo_queue              = true
  sqs_managed_sse_enabled = true
  redrive_policy          = jsonencode({ deadLetterTargetArn = aws_sqs_queue.dlq.arn, maxReceiveCount = 5 })
}
resource "aws_cloudwatch_metric_alarm" "queue" {
  alarm_actions       = local.alarm_targets
  alarm_name          = "${local.name}-backlog"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = aws_sqs_queue.events.name }
  statistic           = "Maximum"
  period              = 60
  threshold           = 60
  evaluation_periods  = 2
  comparison_operator = "GreaterThanThreshold"
}
resource "aws_ecr_repository" "app" {
  name                 = local.name
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
  encryption_configuration { encryption_type = "KMS" }
}
output "registry" { value = aws_ecr_repository.app.repository_url }

