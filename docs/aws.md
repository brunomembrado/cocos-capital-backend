# Runbook de AWS · us-east-1

La infraestructura está definida en Terraform. No se ejecutó contra una cuenta real. El uso de VPN, NAT, ALB, Aurora y ECS genera costos incluso con poco tráfico. El sistema es una demostración de trading simulado. El perfil prod excluye el importador educativo y el simulador se desactiva por defecto.

## Antes de crear recursos

1. Separar dev y prod por cuenta o por estado. Configurar un bucket S3 privado, cifrado y versionado en Virginia, con permisos para usar el lockfile de Terraform. Configurar el proveedor OIDC de GitHub en IAM con audiencia `sts.amazonaws.com`.
2. Importar en ACM el certificado de servidor y la cadena para la autenticación mutua de Client VPN. Conservar las claves de clientes fuera del repositorio. La VPN permite el puerto 5432 por grupo de seguridad. Restringir los permisos de base de datos del operador y mantener las revocaciones al día.
3. Crear un cliente OAuth web en el proyecto de Google elegido y registrar `https://cocos-ENV-ACCOUNT.auth.us-east-1.amazoncognito.com/oauth2/idpresponse` cambiando ENV y ACCOUNT. En Secrets Manager guardar un JSON con `client_secret`. La referencia dinámica de CloudFormation evita guardar el valor en Terraform. Usar [login.mjs](../examples/login.mjs) desde la página HTTPS de callback. El cliente inicia Authorization Code con PKCE y verifica state.
4. Usar Node 24, pnpm 12.23.0, Terraform ≥1.14, AWS CLI, Docker, Bash 5, jq y zip. Conservar las variables en archivos ignorados. Preparar `infra/dev.tfvars` con los campos siguientes.

```hcl
account                  = "123456789012"
environment              = "dev"
server_certificate_arn   = "arn:aws:acm:us-east-1:123456789012:certificate/REPLACE"
client_ca_arn            = "arn:aws:acm:us-east-1:123456789012:certificate/REPLACE"
github_oidc_provider_arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
github_repository_id     = "1498198105" # brunomembrado/cocos-capital-backend
google_client_id         = "REPLACE.apps.googleusercontent.com"
google_secret_name       = "cocos-dev/google"
callback_url             = "https://example.org/oauth/callback"
simulate                 = true
start_services           = true
gateway_access_logs      = true
image_digest             = "sha256:0000000000000000000000000000000000000000000000000000000000000000"
```

El digest provisional solo sirve para crear el registro y el contenedor de secretos. Para V2 se requiere el simulador en dev. Mantener deshabilitado el acceso de usuarios en ambientes sin precios ni venue. La configuración no conecta un bróker. Revisar las redes 10.82.0.0/16 y 10.83.0.0/22 antes de usar la VPN. Terraform requiere dos zonas disponibles que admitan [VPC Link V2 en Virginia](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-vpc-links-v2.html). El filtro usa los identificadores de zona porque sus nombres dependen de la cuenta.

## Observabilidad

Para el ejemplo, configurar primero el [rol regional de CloudWatch de API Gateway](https://docs.aws.amazon.com/apigateway/latest/developerguide/set-up-logging.html) en la cuenta de destino. Ese ajuste se comparte entre APIs y Terraform lo deja bajo control del administrador. Con `gateway_access_logs = true` también quedan registradas las solicitudes rechazadas en el gateway. La integración pasa `context.requestId` como `X-Request-Id` a NestJS. Usar `gatewayId` para distinguir solicitudes que comparten un ID de cliente. Los logs de aplicación y la auditoría funcionan de forma independiente.

Configurar `alarm_topic_arn` con un tema SNS autorizado y verificar sus suscripciones. Sin él las alarmas cambian de estado en CloudWatch sin enviar avisos. Los umbrales iniciales son p95 superior a 500 ms por API durante tres minutos, uso medio de capacidad de Aurora de al menos 90 % durante cinco minutos, cualquier mensaje visible en DLQ, discrepancias contables o tres minutos sin auditoría. Revisar con tráfico representativo. Los identificadores de solicitudes se mantienen en logs para evitar dimensiones de alta cardinalidad. Los logs, alarmas y métricas personalizadas generan cargos.

## Validación sin credenciales

```sh
pnpm install --frozen-lockfile
bash infra/bundle.sh
terraform -chdir=infra fmt -recursive -check
terraform -chdir=infra init -backend=false
terraform -chdir=infra validate
terraform -chdir=infra test
```

## Primer despliegue con costos

Solo después de elegir la cuenta, confirmar el presupuesto y revisar el plan. Desde la raíz usar el perfil AWS correspondiente. El bootstrap dirigido evita depender de una imagen que todavía no existe.

```sh
export AWS_REGION=us-east-1
aws sts get-caller-identity
terraform -chdir=infra init -reconfigure -backend-config="bucket=$BUCKET" -backend-config="key=cocos/dev.tfstate" -backend-config=region=us-east-1
terraform -chdir=infra apply -var-file=dev.tfvars -target=aws_ecr_repository.app -target=aws_secretsmanager_secret.runtime
repo=$(terraform -chdir=infra output -raw registry)
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin "${repo%%/*}"
tag=$(git rev-parse HEAD)
docker build --platform linux/amd64 -t "$repo:$tag" .
docker push "$repo:$tag"
aws ecr describe-images --repository-name cocos-dev --image-ids "imageTag=$tag" --query 'imageDetails[0].imageDigest' --output text
```

Sustituir el digest en `dev.tfvars`. En Secrets Manager guardar una contraseña aleatoria distinta por servicio en formato JSON con la clave `password`. En dev se usan `cocos-dev/db/read`, `cocos-dev/db/trading`, `cocos-dev/db/execution`, `cocos-dev/db/socket` y `cocos-dev/db/market`. Agregar `cocos-dev/db/simulator` solo si `simulate = true`. En prod usar el prefijo `cocos-prod/db/` y omitir `market`. Aurora administra la credencial de `migrator`. Consultar [permisos por rol](roles.md) y mantener fuera de Git los secretos y archivos de estado.

### Crear el entorno y migrar antes de arrancar ECS

Dejar `start_services = true` en el archivo de variables de cada entorno. Solo en el primer plan sobre un entorno nuevo, sobrescribirlo con `false` para crear el clúster, Aurora y la tarea de migración sin lanzar las APIs, los workers ni el autoescalado. **Usar `false` en un entorno ya activo planificaría eliminar sus servicios ECS.**

```bash
set -euo pipefail
terraform -chdir=infra plan -var-file=dev.tfvars -var='start_services=false' -out=bootstrap.tfplan
terraform -chdir=infra apply bootstrap.tfplan

request=$(terraform -chdir=infra output -json migration_task)
cluster=$(jq -er '.cluster' <<<"$request")
task=$(aws ecs run-task --cli-input-json "$request" --output json |
  jq -er 'if (.failures | length) == 0 and (.tasks | length) == 1
          then .tasks[0].taskArn else error("No se pudo iniciar la migración") end')
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
aws ecs describe-tasks --cluster "$cluster" --tasks "$task" --output json |
  jq -e '(.failures | length) == 0 and (.tasks | length) == 1 and
         (.tasks[0].containers | length) == 1 and .tasks[0].containers[0].exitCode == 0'

terraform -chdir=infra plan -var-file=dev.tfvars -out=dev.tfplan
terraform -chdir=infra apply dev.tfplan
```

El segundo plan usa el valor persistido en `dev.tfvars` y arranca los servicios solo después de que la migración termine con código cero. Ante un error, revisar la tarea en ECS y el grupo `/cocos/dev` en CloudWatch. Corregir la causa y repetir desde `request=...` si la infraestructura ya está lista. Para cambios posteriores conservar `start_services = true` y omitir el plan inicial.

La migración en AWS importa solamente el esquema y los instrumentos. Para cada cuenta de prueba autorizada, provisionar el usuario con un operador de base de datos y asociarlo en `identities` al `sub` emitido por el pool de Cognito. No vincular cuentas por correo. Para fondear cuentas de prueba, una herramienta administrativa debe bloquear la cuenta, registrar CASH_IN y llamar a [bookFill](../src/adapters/postgres/settlement.ts) en la misma transacción. Insertar solo un fill dejaría los saldos y el ledger incompletos. La API pública no expone fondeo.

Con el simulador habilitado, ECS ejecuta el mercado simulado como segundo contenedor de la tarea `simulator`. Escucha por loopback y corre sin credenciales de base de datos. El pipeline actualiza ambos contenedores al mismo digest. Para incorporar el contenedor a una definición ECS preexistente, aplicar Terraform y detener el worker anterior antes de iniciar la revisión con la saga, para evitar que ambos procesen órdenes en paralelo.

### Actualización única desde las migraciones 01 a 08

En instalaciones nuevas se crea el esquema directamente. Para actualizar una base anterior con `08.sql` aplicada, programar mantenimiento antes del primer despliegue. Detener el tráfico y todos los procesos anteriores, guardar una copia recuperable y ejecutar la tarea de migración de la nueva imagen. [La actualización](../db/migrations/0001_trading_baseline/legacy-upgrade.sql) retira las rutinas anteriores. Verificar que la vista `discrepancies` esté vacía antes de habilitar las nuevas tareas y reabrir el tráfico. Si falla la validación tras el commit, restaurar la copia antes de arrancar la imagen anterior. Este cambio requiere coordinación manual porque las dos imágenes son incompatibles con el mismo esquema.

## Activación de CI/CD

- Guardar la salida `github_role` en GitHub Actions Variables como `DEV_ROLE_ARN` o `PROD_ROLE_ARN` para el ambiente ya creado. Las ramas aceptadas se fijan en la política de confianza. Sin la variable, la publicación de imágenes y el despliegue quedan omitidos.
- El resumen del job `infrastructure` indica los IDs del repositorio y del propietario. Verificar el [formato del sujeto de OIDC](https://docs.github.com/en/actions/reference/security/oidc) antes de habilitarlo. Usar `github_legacy_subject = true` solo para un sujeto anterior basado en nombres.
- Cada push a `dev` o `main` y cada PR pasa por compilación, formato, cobertura, contratos, regresión, permisos de PostgreSQL, simulación de deploy, auditoría y Terraform. Solo los pushes con rol configurado despliegan. Se verifican los hashes de la imagen que pasó E2E y el paquete Lambda. Se rechazan un SHA superado, otra cuenta AWS y una imagen ECR que difiera de la probada. El pipeline usa el SHA como tag inmutable, corre la migración, registra revisiones por digest y verifica el ARN y estado de cada despliegue. Lambda se actualiza al final con control de revisión. Para cambios de infraestructura revisar plan y aplicar por separado.
- Las APIs tienen dos grupos de destino por servicio [asociados a la misma regla del ALB](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/troubleshooting-blue-green.html), con pesos iniciales de 100 para azul y 0 para verde. ECS comprueba el estado de los destinos y conmuta el tráfico por servicio. Terraform conserva los pesos elegidos por ECS en cada despliegue. La ventana de observación es de 10 minutos. El circuit breaker y la alarma de 5xx permiten revertir. Los workers cambian por tandas. Ante un fallo del lote, el script solicita la reversión de los despliegues en curso y restaura las revisiones anteriores de los servicios ya actualizados si siguen bajo su control. El operador debe confirmar que la reversión finalizó. Los cambios de esquema quedan aplicados.
- Separar ampliación del esquema, migración de datos y retiro de columnas en releases compatibles. Para una reversión coordinada restaurar revisiones anteriores por servicio y el artefacto Lambda anterior. Verificar estabilidad y reconciliación. No revertir movimientos financieros mediante DELETE.
- Antes de admitir tráfico, comprobar OAuth real, aislamiento de cuentas, WSS, conectividad VPN, recuperación de una copia, cambios de tráfico y rollback con una revisión de prueba en dev. Revisar alertas, asociar canales de aviso y confirmar los límites de conexiones de Aurora. El parámetro opcional `otel_endpoint` activa instrumentación HTTP y PostgreSQL hacia un colector OTLP privado provisto por el operador.
- Consultar en CloudWatch los grupos `/cocos/dev` y `/cocos/prod`. Investigar cualquier `audit` distinto de cero, DLQ no vacía, orden IN_DOUBT, aumento de 5xx o atraso de cola. Verificar duplicados antes de redrive. Programar pruebas periódicas de restauración. Revisar el presupuesto en AWS Budgets.

Para retirar dev revisar primero `terraform plan -destroy` en el estado correcto. Conservar snapshots y revisar recursos residuales, imágenes y costos. Prod tiene protección de borrado en Aurora.
