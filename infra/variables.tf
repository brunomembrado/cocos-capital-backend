variable "start_services" {
  description = "Create ECS services and scaling policies. Override to false only for the initial database bootstrap."
  type        = bool
  default     = true
  nullable    = false
}
