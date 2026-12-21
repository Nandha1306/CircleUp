$ErrorActionPreference='Stop'
$env:NODE_ENV='test'
$pass=[guid]::NewGuid().ToString('N')
$pg=docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_DB=ni_test -e "POSTGRES_PASSWORD=$pass" postgres:17-alpine
if ($LASTEXITCODE){throw 'postgres'}
try {
 $port=(docker port $pg 5432/tcp).Split(':')[-1]
 $env:DATABASE_URL="postgres://postgres:$pass@127.0.0.1:$port/ni_test"
 for ($i=0;$i -lt 40;$i++){docker exec $pg pg_isready -h 127.0.0.1 -U postgres -d ni_test | Out-Null; if (!$LASTEXITCODE){break}; Start-Sleep 1}
 $vk=docker run --rm -d -p 127.0.0.1::6379 valkey/valkey:8-alpine
 if ($LASTEXITCODE){throw 'valkey'}
 try {
  $vport=(docker port $vk 6379/tcp).Split(':')[-1]
  $env:NI_TEST_STREAM="redis://127.0.0.1:$vport"
  node --import tsx tests/acceptance/notifications-live.mjs
  if ($LASTEXITCODE){throw 'acceptance'}
 } finally {docker stop $vk | Out-Null}
} finally {docker stop $pg | Out-Null}
