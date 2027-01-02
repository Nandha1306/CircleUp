terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  backend "s3" {
    bucket       = "circleup-tfstate-601669030513"
    key          = "prod/terraform.tfstate"
    region       = "ap-south-1"
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-south-1"
  default_tags {
    tags = { Project = "circleup", Environment = "prod", ManagedBy = "terraform" }
  }
}

provider "aws" {
  alias  = "singapore"
  region = "ap-southeast-1"
  default_tags {
    tags = { Project = "circleup", Environment = "prod", ManagedBy = "terraform" }
  }
}

variable "alarm_email" {
  type      = string
  sensitive = true # the repository is public, keep the address out of logs
}

variable "open_port_80" {
  type    = bool
  default = false # true only while issuing the certificate
}

locals {
  account = "601669030513"
  servers = {
    primary = "ap-south-1a"
    standby = "ap-south-1b"
  }
  app_servers = { primary = "ap-south-1a" }
}

# ---------- Network ----------
resource "aws_vpc" "main" {
  cidr_block           = "10.20.0.0/16"
  enable_dns_hostnames = true
  tags                 = { Name = "circleup-prod" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
}

resource "aws_subnet" "public" {
  for_each          = local.servers
  vpc_id            = aws_vpc.main.id
  availability_zone = each.value
  cidr_block        = each.key == "primary" ? "10.20.1.0/24" : "10.20.2.0/24"
  tags              = { Name = "circleup-prod-public-${each.key}" }
}

resource "aws_subnet" "db" {
  for_each          = local.servers
  vpc_id            = aws_vpc.main.id
  availability_zone = each.value
  cidr_block        = each.key == "primary" ? "10.20.11.0/24" : "10.20.12.0/24"
  tags              = { Name = "circleup-prod-db-${each.key}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

# ---------- Security groups (no SSH) ----------
resource "aws_security_group" "app" {
  name        = "circleup-prod-app"
  description = "HTTPS only"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.app.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  count             = var.open_port_80 ? 1 : 0
  security_group_id = aws_security_group.app.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 80
  to_port           = 80
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.app.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_security_group" "db" {
  name        = "circleup-prod-db"
  description = "PostgreSQL from app servers only"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.app.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}

# ---------- Storage ----------
resource "aws_s3_bucket" "media" {
  bucket        = "circleup-prod-media-${local.account}"
  force_destroy = true # demo: allows teardown
}

resource "aws_s3_bucket" "backup" {
  provider      = aws.singapore
  bucket        = "circleup-prod-backup-${local.account}"
  force_destroy = false # copy the backups out before removing this
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_public_access_block" "backup" {
  provider                = aws.singapore
  bucket                  = aws_s3_bucket.backup.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "backup" {
  provider = aws.singapore
  bucket   = aws_s3_bucket.backup.id
  versioning_configuration {
    status = "Enabled"
  }
}

# ---------- Secrets (empty containers, values are added by hand) ----------
resource "aws_secretsmanager_secret" "app" {
  for_each                = toset(["db-users", "media-db", "brevo", "firebase", "livekit", "certs"])
  name                    = "circleup/prod/${each.key}"
  recovery_window_in_days = 7
}

# ---------- Logs ----------
resource "aws_cloudwatch_log_group" "app" {
  name              = "/circleup/prod"
  retention_in_days = 14
}

# ---------- Server role ----------
resource "aws_iam_role" "ec2" {
  name = "circleup-prod-ec2"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy_attachment" "ecr" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly"
}

resource "aws_iam_role_policy" "app" {
  name = "circleup-prod-app"
  role = aws_iam_role.ec2.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [for s in aws_secretsmanager_secret.app : s.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.media.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:GetObject"]
        Resource = "${aws_s3_bucket.backup.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = [aws_s3_bucket.media.arn, aws_s3_bucket.backup.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
        Resource = "${aws_cloudwatch_log_group.app.arn}:*"
      }
    ]
  })
}

resource "aws_iam_instance_profile" "ec2" {
  name = "circleup-prod-ec2"
  role = aws_iam_role.ec2.name
}

# ---------- Servers ----------
data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

resource "aws_instance" "app" {
  for_each               = local.app_servers
  ami                    = nonsensitive(data.aws_ssm_parameter.ubuntu.value)
  instance_type          = "m7i-flex.large"
  subnet_id              = aws_subnet.public[each.key].id
  vpc_security_group_ids = [aws_security_group.app.id]
  iam_instance_profile   = aws_iam_instance_profile.ec2.name

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 2 # containers need the server role
  }

  root_block_device {
    volume_size = 40
    volume_type = "gp3"
    encrypted   = true
  }

  user_data = <<-EOT
    #!/bin/bash
    set -eux
    apt-get update
    apt-get install -y docker.io docker-compose-v2 postgresql-client git jq
    snap install aws-cli --classic
    usermod -aG docker ubuntu
    systemctl enable --now docker
  EOT

  lifecycle {
    ignore_changes = [ami, user_data] # never replace a running server by surprise
  }

  tags = { Name = "circleup-prod-${each.key}" }

  depends_on = [aws_route_table_association.public]
}

resource "aws_eip" "app" {
  for_each = local.app_servers
  domain   = "vpc"
  tags     = { Name = "circleup-prod-${each.key}" }

  depends_on = [aws_internet_gateway.main]
}

resource "aws_eip_association" "app" {
  for_each      = local.app_servers
  instance_id   = aws_instance.app[each.key].id
  allocation_id = aws_eip.app[each.key].id
}

# ---------- Database ----------
resource "aws_db_subnet_group" "main" {
  name       = "circleup-prod"
  subnet_ids = [for s in aws_subnet.db : s.id]
}

resource "aws_db_instance" "main" {
  identifier                  = "circleup-prod-db"
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = "db.t4g.micro"
  allocated_storage           = 20
  storage_type                = "gp3"
  storage_encrypted           = true
  username                    = "circleup_admin"
  manage_master_user_password = true # AWS keeps the password in Secrets Manager
  db_subnet_group_name        = aws_db_subnet_group.main.name
  vpc_security_group_ids      = [aws_security_group.db.id]
  publicly_accessible         = false
  multi_az                    = false # not available on the Free plan
  backup_retention_period     = 1     # Free plan limits retention
  deletion_protection         = false # demo: removed on 6 January
  skip_final_snapshot         = false
  final_snapshot_identifier   = "circleup-prod-final"
}

# ---------- Alarms ----------
resource "aws_sns_topic" "alarms" {
  name = "circleup-prod-alarms"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

resource "aws_cloudwatch_metric_alarm" "status" {
  for_each            = local.app_servers
  alarm_name          = "circleup-prod-${each.key}-status"
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed"
  dimensions          = { InstanceId = aws_instance.app[each.key].id }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

output "public_ips" {
  value = { for k, v in aws_eip.app : k => v.public_ip }
}

output "database_endpoint" {
  value = aws_db_instance.main.address
}
