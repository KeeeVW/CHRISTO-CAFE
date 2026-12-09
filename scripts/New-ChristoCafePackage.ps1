param(
  [string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'release'),
  [ValidatePattern('^[A-Za-z0-9._-]+$')]
  [string]$PackageName = 'CHRISTO-CAFE-Standalone',
  [string]$PostgresInstallerPath,
  [string]$NodeLicensePath,
  [string]$NodeExecutablePath = (Get-Command node.exe -ErrorAction Stop).Source
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$packagePath = Join-Path $OutputDirectory $PackageName
$buildPath = Join-Path $OutputDirectory ".$PackageName.build.$([Guid]::NewGuid().ToString('N'))"
$postgresInstallerName = 'postgresql-16.15-5-windows-x64.exe'
$postgresInstallerSize = 350MB
$nodeVersionOutput = & $NodeExecutablePath --version
$buildNodeVersionOutput = & (Get-Command node.exe -ErrorAction Stop).Source --version
if ($LASTEXITCODE -ne 0 -or $nodeVersionOutput -notmatch '^v(\d+)\.') {
  throw "Could not read the Node.js version from $NodeExecutablePath."
}
if ($nodeVersionOutput -ne 'v24.19.0') { throw 'Node.js v24.19.0 is required to build the standalone package.' }
if ($nodeVersionOutput -ne $buildNodeVersionOutput) {
  throw "The bundled Node.js version ($nodeVersionOutput) must match the Node.js version used by pnpm ($buildNodeVersionOutput) because the API includes native dependencies."
}
$pnpmVersion = & corepack pnpm --version
if ($LASTEXITCODE -ne 0 -or $pnpmVersion -ne '12.14.0') {
  throw "pnpm 12.14.0 is required to build the standalone package; found $pnpmVersion."
}
if (-not (Test-Path -LiteralPath $NodeExecutablePath -PathType Leaf)) {
  throw "Node.js runtime was not found: $NodeExecutablePath"
}
if (Test-Path -LiteralPath $packagePath) {
  throw "The output folder already exists and will not be overwritten: $packagePath"
}

$postgresInstallerPath = if ($PostgresInstallerPath) {
  (Resolve-Path -LiteralPath $PostgresInstallerPath -ErrorAction Stop).Path
} else {
  $releaseInstaller = Join-Path $projectRoot "release\CHRISTO-CAFE-Standalone\runtime\$postgresInstallerName"
  if (Test-Path -LiteralPath $releaseInstaller -PathType Leaf) {
    (Resolve-Path -LiteralPath $releaseInstaller).Path
  } else {
    throw "The local PostgreSQL installer is unavailable. Supply -PostgresInstallerPath with $postgresInstallerName; package creation does not download files."
  }
}
if ($postgresInstallerPath -and (Get-Item -LiteralPath $postgresInstallerPath).Length -lt $postgresInstallerSize) {
  throw 'The supplied PostgreSQL installer is unexpectedly small.'
}
if ($postgresInstallerPath -and (Split-Path -Leaf $postgresInstallerPath) -ne $postgresInstallerName) {
  throw "The supplied PostgreSQL installer must be named $postgresInstallerName."
}
$nodeLicensePath = if ($NodeLicensePath) {
  (Resolve-Path -LiteralPath $NodeLicensePath -ErrorAction Stop).Path
} else {
  $licenseCandidates = @(
    (Join-Path (Split-Path -Parent $NodeExecutablePath) 'LICENSE'),
    (Join-Path (Split-Path -Parent $NodeExecutablePath) 'LICENSE.txt'),
    (Join-Path $projectRoot 'release\CHRISTO-CAFE-Standalone\runtime\LICENSE-node.txt')
  )
  $licenseCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $nodeLicensePath) {
  throw 'A local Node.js license file is required. Supply -NodeLicensePath; package creation does not download files.'
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $buildPath -Force | Out-Null
try {
  Push-Location $projectRoot
  try {
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules\.pnpm') -PathType Container)) {
      throw 'Project dependencies are not already installed. Restore them explicitly before building the standalone package.'
    }
    Push-Location (Join-Path $projectRoot 'apps\api')
    try {
      & $NodeExecutablePath -e 'const { Prisma, PrismaClient } = require("@prisma/client"); if (!Prisma.Decimal) throw new Error("Prisma Client is missing or invalid"); new Prisma.Decimal("1.25"); new PrismaClient();'
      if ($LASTEXITCODE -ne 0) {
        throw 'The generated Prisma Client is missing or invalid. Generate it explicitly when no application process is using the client, then retry.'
      }
    } finally {
      Pop-Location
    }
    & corepack pnpm build
    if ($LASTEXITCODE -ne 0) { throw 'The production build failed.' }

    $appPath = Join-Path $buildPath 'app'
    & corepack pnpm --config.node-linker=hoisted --filter @christo-cafe/api deploy --prod --legacy $appPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the production API dependency bundle.' }
  } finally {
    Pop-Location
  }

  $linkedAppEntry = Get-ChildItem -LiteralPath $appPath -Force -Recurse -Attributes ReparsePoint |
    Select-Object -First 1
  if ($linkedAppEntry) {
    throw "The production app contains a non-portable linked entry: $($linkedAppEntry.FullName)"
  }
  Remove-Item -LiteralPath (Join-Path $appPath 'node_modules\.modules.yaml') -Force -ErrorAction SilentlyContinue

  $nodePath = Join-Path $buildPath 'runtime'
  $scriptsPath = Join-Path $buildPath 'scripts'
  New-Item -ItemType Directory -Path $nodePath, $scriptsPath -Force | Out-Null
  Copy-Item -LiteralPath $NodeExecutablePath -Destination (Join-Path $nodePath 'node.exe')
  Copy-Item -LiteralPath $nodeLicensePath -Destination (Join-Path $nodePath 'LICENSE-node.txt')
  if ((Get-Item -LiteralPath (Join-Path $nodePath 'LICENSE-node.txt')).Length -lt 1000) {
    throw 'The local Node.js license file is incomplete.'
  }

  $runtimeInstaller = Join-Path $nodePath $postgresInstallerName
  Copy-Item -LiteralPath $postgresInstallerPath -Destination $runtimeInstaller
  if ((Get-Item -LiteralPath $runtimeInstaller).Length -lt $postgresInstallerSize) {
    throw 'The PostgreSQL installer download is incomplete.'
  }

  # The package's web server (app\scripts\Serve-ChristoCafeWeb.cjs) serves the
  # frontend from app\dist\public by default.
  $appDist = Join-Path $appPath 'dist'
  $webBuild = Join-Path $projectRoot 'apps\web\dist'
  if (-not (Test-Path -LiteralPath (Join-Path $webBuild 'index.html') -PathType Leaf)) {
    throw "The frontend production build was not found: $webBuild"
  }
  Copy-Item -LiteralPath $webBuild -Destination (Join-Path $appDist 'public') -Recurse -Force
  if (-not (Test-Path -LiteralPath (Join-Path $appDist 'public\index.html') -PathType Leaf)) {
    throw 'The production frontend was not included in the API deployment.'
  }
  if (-not (Test-Path -LiteralPath (Join-Path $appPath 'prisma\migrations') -PathType Container)) {
    throw 'Prisma migrations were not included in the API deployment.'
  }
  $env:CHECKPOINT_DISABLE = '1'  # no Prisma update check over the internet
  $prismaCli = Join-Path $appPath 'node_modules\prisma\build\index.js'
  if (-not (Test-Path -LiteralPath $prismaCli -PathType Leaf)) {
    throw 'The production Prisma CLI was not included in the API deployment.'
  }
  Push-Location $appPath
  try {
    & (Join-Path $nodePath 'node.exe') $prismaCli generate --schema (Join-Path $appPath 'prisma\schema.prisma')
    if ($LASTEXITCODE -ne 0) { throw 'Prisma Client generation in the production package failed.' }
  } finally {
    Pop-Location
  }
  Push-Location $appPath
  try {
    $runtimeNode = Join-Path $nodePath 'node.exe'
    & $runtimeNode -e 'const { Prisma, PrismaClient } = require("@prisma/client"); if (!Prisma.Decimal) throw new Error("Prisma Client was not generated"); new Prisma.Decimal("1.25"); new PrismaClient(); require("bcrypt").hashSync("package-runtime-check", 4);'
    if ($LASTEXITCODE -ne 0) { throw 'The bundled Node.js runtime could not load Prisma Client or bcrypt.' }
  } finally {
    Pop-Location
  }
  Get-ChildItem -LiteralPath $appPath -Filter '*.map' -File -Recurse |
    Remove-Item -Force
  Get-ChildItem -LiteralPath $appPath -File -Recurse |
    Where-Object { $_.Name -match '(^|[.-])(test|spec)([.-]|$)' } |
    Remove-Item -Force
  $developmentDirectories = Get-ChildItem -LiteralPath $appPath -Directory -Force -Recurse |
    Where-Object { $_.Name -in @('__tests__', 'test', 'tests', 'coverage', 'playwright-report', 'test-results', '.cache', '.vite') } |
    Sort-Object { $_.FullName.Length } -Descending
  foreach ($directory in $developmentDirectories) {
    if (Test-Path -LiteralPath $directory.FullName) {
      Remove-Item -LiteralPath $directory.FullName -Recurse -Force
    }
  }
  if ((Get-ChildItem -LiteralPath $appPath -Filter '*.map' -File -Recurse).Count -gt 0) {
    throw 'Source maps remain in the production package.'
  }
  if (Get-ChildItem -LiteralPath $appPath -Directory -Force -Recurse |
      Where-Object { $_.Name -in @('__tests__', 'test', 'tests', 'coverage', 'playwright-report', 'test-results', '.cache', '.vite') } |
      Select-Object -First 1) {
    throw 'A development or test cache directory remains in the production package.'
  }

  $appScriptsPath = Join-Path $appPath 'scripts'
  New-Item -ItemType Directory -Path $appScriptsPath -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $projectRoot 'apps\api\scripts\Export-ChristoCafeData.cjs') -Destination $appScriptsPath
  Copy-Item -LiteralPath (Join-Path $projectRoot 'apps\api\scripts\Serve-ChristoCafeWeb.cjs') -Destination $appScriptsPath
  foreach ($scriptName in @(
      'Install-ChristoCafe-Standalone.ps1',
      'Start-ChristoCafe-Standalone.ps1',
      'Stop-ChristoCafe-Standalone.ps1',
      'Create-ChristoCafeDesktopShortcut.ps1',
      'Backup-ChristoCafe.ps1',
      'Install-ChristoCafeBackupSchedule.ps1',
      'Verify-ChristoCafeBackup.ps1',
      'Restore-ChristoCafeBackup.ps1',
      'Test-ChristoCafeHealth.ps1'
    )) {
    $scriptSource = Join-Path $PSScriptRoot $scriptName
    if (-not (Test-Path -LiteralPath $scriptSource -PathType Leaf)) {
      throw "Required deployment script is missing: $scriptName"
    }
    Copy-Item -LiteralPath $scriptSource -Destination $scriptsPath
    if ($scriptName -in @('Backup-ChristoCafe.ps1', 'Verify-ChristoCafeBackup.ps1')) {
      Copy-Item -LiteralPath $scriptSource -Destination $appScriptsPath
    }
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-ChristoCafe.bat') -Destination $buildPath
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-ChristoCafe.bat') -Destination $buildPath
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Stop-ChristoCafe.bat') -Destination $buildPath
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'START-CHRISTO-CAFE.bat') -Destination $buildPath
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'STOP-CHRISTO-CAFE.bat') -Destination $buildPath
  foreach ($documentName in @(
      'INSTALLATION_GUIDE.md',
      'OFFLINE_DEPLOYMENT_GUIDE.md',
      'TROUBLESHOOTING.md',
      'PRODUCTION_DEPLOYMENT.md',
      'TRANSFER_GUIDE.md',
      'VERIFICATION_REPORT.md'
    )) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $documentName) -Destination $buildPath
  }
  foreach ($launcherName in @('start.bat', 'stop.bat', 'restart.bat', 'health-check.bat')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $launcherName) -Destination $buildPath
  }

  $installerHash = (Get-FileHash -LiteralPath $runtimeInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
  $nodeHash = (Get-FileHash -LiteralPath (Join-Path $nodePath 'node.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
  @"
CHRISTO CAFE standalone package
Built: $(Get-Date -Format o)
Node.js: $nodeVersionOutput
PostgreSQL: 16.15
PostgreSQL installer SHA-256: $installerHash
Node.js executable SHA-256: $nodeHash
"@ | Set-Content -LiteralPath (Join-Path $buildPath 'PACKAGE-INFO.txt') -Encoding UTF8

  @'
تثبيت وتشغيل CHRISTO CAFE - Windows 64-bit

المتطلبات:
- Windows 10/11 بنظام 64-bit.
- مساحة خالية لا تقل عن مساحة الحزمة (0.73 GiB حاليًا)، بالإضافة إلى مساحة PostgreSQL وقاعدة البيانات والنسخ الاحتياطية.
- صلاحية Administrator للتثبيت الأول فقط.
- تثبيت Google Chrome لفتح التطبيق من الاختصار.
- يحتوي هذا المجلد على Node.js وملف تثبيت PostgreSQL 16، ويعمل محليًا بعد التثبيت.

التثبيت:
1. أنشئ مجلدًا جديدًا وفارغًا باسم C:\CHRISTO-CAFE على قرص محلي ثابت NTFS، ثم انسخ محتويات مجلد CHRISTO-CAFE-Standalone من الفلاشة إليه مباشرة؛ يجب أن يكون Install-ChristoCafe.bat داخل C:\CHRISTO-CAFE مباشرة، لا داخل مجلد فرعي. إذا كان المجلد موجودًا من تثبيت سابق، لا تدمج الملفات ولا تستبدلها؛ توقف واطلب مراجعة الإعداد السابق. لا تشغّل البرنامج يوميًا من الفلاشة.
2. افتح C:\CHRISTO-CAFE وشغّل Install-ChristoCafe.bat أو START-CHRISTO-CAFE.bat. وافق على مطالبة UAC؛ يلزم حساب Windows بصلاحية Administrator لتثبيت PostgreSQL وإنشاء الخدمة. لا تغلق نافذة التثبيت قبل ظهور رسالة الاكتمال.
3. في مثبّت PostgreSQL المضمّن، ثبّت PostgreSQL Server وCommand Line Tools في المسار الافتراضي C:\Program Files\PostgreSQL\16، مع اسم الخدمة الافتراضي postgresql-x64-16 والمنفذ 5432. اختر كلمة مرور قوية لحساب postgres واحفظها في مكان آمن؛ سيطلبها إعداد CHRISTO CAFE بعد انتهاء المثبّت. لا تغيّر المسار أو اسم الخدمة أو المنفذ، ولا تحتاج إلى Stack Builder أو اتصال إنترنت.
4. أدخل كلمة مرور postgres التي اخترتها. بعد ذلك أنشئ وأكّد كلمات مرور قوية وفريدة لحساب المدير وحسابي الكاشير؛ الحد الأدنى لكل منها 12 حرفًا. أسماء المستخدمين هي admin وmorning وnight. لا توجد كلمات مرور افتراضية، ولن تحفظ كلمات مرور الدخول في مجلد الحزمة.
5. ينتظر الإعداد تشغيل خدمة PostgreSQL، وإنشاء قاعدة christo_cafe ودور christo الجديدين، وتطبيق الترحيلات، وإنشاء الحسابات، ثم ينشئ اختصار CHRISTO CAFE على سطح مكتب مستخدم Windows الذي نفّذ التثبيت. استخدم حساب Windows نفسه للتثبيت والتشغيل اليومي.
6. بعد ظهور رسالة اكتمال التثبيت، يحاول الإعداد بدء التطبيق وفتح Chrome على http://localhost:5800 تلقائيًا. إذا لم تُفتح الصفحة، راجع السجلات ثم شغّل اختصار CHRISTO CAFE أو START-CHRISTO-CAFE.bat. في المرات التالية استخدم الاختصار أو BAT. بعد التأكد من اكتمال الإعداد، افصل الفلاشة.

الاستعادة بعد تعثر التثبيت:
- اقرأ نص الخطأ وملف %ProgramData%\CHRISTO-CAFE\logs\install.log. لا تكرر المثبّت إذا بدأ تثبيت PostgreSQL أو أُنشئ مجلد بيانات التطبيق؛ فالإعداد الجزئي يحتاج فحصًا يدويًا ولا يدعم الاستكمال التلقائي.
- لا تحذف C:\ProgramData\CHRISTO-CAFE أو مجلد بيانات PostgreSQL، ولا تحذف قاعدة christo_cafe أو دور christo، ولا تعِد تثبيت PostgreSQL ولا تدمج ملفات الحزمة فوق مجلد سابق. احتفظ بالرسالة والسجل والنسخ الاحتياطية واطلب مراجعة مسؤول النظام.
- إذا كانت الخدمة تعمل، لا توقفها ولا تغيّر كلمة مرور postgres. يمكن استخدام scripts\Restore-ChristoCafeBackup.ps1 لاستعادة نسخة سليمة إلى قاعدة جديدة منفصلة؛ لا يبدّل ذلك قاعدة التطبيق.

إعداد الطابعة:
1. ثبّت تعريف Windows الخاص بطابعة Xprinter XP-S200M من وسيط/مصدر موثوق، ثم افتح Settings > Bluetooth & devices > Printers & scanners وأضف الطابعة.
2. من Printer properties / Printing preferences اختر مقاس الورق المطابق للرول (58 أو 80 مم) واضبط القص/الهوامش بحسب الطابعة. لا تغيّر إعدادات المنفذ أو تشارك الطابعة على الشبكة.
3. من شاشة الإيصال اختر المقاس نفسه. وضع الطباعة العادي يفتح نافذة الطباعة لاختيار طابعة Xprinter؛ وضع kiosk يرسل إلى طابعة Windows الافتراضية ويحتاج إعداد kiosk منفصلًا، لذلك اتركه معطلًا ما لم يُضبط عمدًا. اختبر بطباعة إيصال محفوظ موجود، لا بإنشاء عملية بيع تجريبية على بيانات حقيقية.
4. توافق تعريف XP-S200M والقص وعرض الإيصال غير مؤكد حتى الاختبار على الطابعة الفعلية.

حماية البيانات:
- لن يواصل المثبّت إذا وجد تثبيتًا أو خدمة PostgreSQL، أو ملفات في C:\Program Files\PostgreSQL\16، أو المنفذ 5432 مشغولًا، أو مجلد بيانات CHRISTO CAFE سابقًا تحت C:\ProgramData\CHRISTO-CAFE، أو قاعدة christo_cafe أو دور christo موجودًا؛ لن يحذفها أو يستبدلها. لا تزل PostgreSQL الموجودة ولا تغيّر قواعدها لمجرد تجاوز هذا الفحص. إذا كانت لديك ملفات PostgreSQL قديمة في مسار آخر أو لا تعرف مصدرها، توقف واطلب مراجعتها بدل تشغيل المثبّت.
- تُخزّن قاعدة البيانات في مجلد بيانات PostgreSQL، خارج مجلد البرنامج. خدمة Windows تبدأ تلقائيًا مع Windows؛ بعد إعادة التشغيل افتح اختصار CHRISTO CAFE لبدء التطبيق. إغلاق المتصفح لا يحذف البيانات، وإغلاق التطبيق لا يوقف قاعدة البيانات.
- إعدادات الاتصال المحلية موجودة في C:\ProgramData\CHRISTO-CAFE\.env. لا تشارك هذا الملف.
- النسخ الاحتياطية تحفظ خارج مجلد البرنامج في C:\CHRISTO-CAFE-Backups. لإنشاء نسخة يدوية، افتح PowerShell وشغّل:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\CHRISTO-CAFE\scripts\Backup-ChristoCafe.ps1" -Reason MANUAL
  ستحتوي النسخة على ملف PostgreSQL بصيغة dump وتصديرات CSV وExcel. انسخ النسخة المهمة دوريًا إلى قرص خارجي منفصل عن جهاز الكاشير.
- لإنشاء نسخة يومية مجدولة اختياريًا، افتح PowerShell وشغّل:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\CHRISTO-CAFE\scripts\Install-ChristoCafeBackupSchedule.ps1"
  تعمل المهمة بعد تسجيل الدخول إلى Windows، بعد الساعة 08:00 بتوقيت القاهرة، وتتطلب بقاء الجهاز وخدمة PostgreSQL متاحين.
- للتحقق من سلامة ملف dump دون استبدال قاعدة التشغيل، شغّل:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\CHRISTO-CAFE\scripts\Verify-ChristoCafeBackup.ps1" -BackupFile "C:\CHRISTO-CAFE-Backups\<اسم-نسخة-الاحتياط>\christo-cafe.dump"
  سيطلب التحقق كلمة مرور postgres، ويستعيد النسخة في قاعدة مؤقتة منفصلة ثم يحذف تلك القاعدة. هذا فحص للنسخة وليس استعادة لقاعدة التشغيل.
- لإنشاء قاعدة استعادة منفصلة دون استبدال قاعدة التشغيل، شغّل:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\CHRISTO-CAFE\scripts\Restore-ChristoCafeBackup.ps1" -BackupFile "C:\CHRISTO-CAFE-Backups\<اسم-نسخة-الاحتياط>\christo-cafe.dump"
  ينشئ السكربت قاعدة christo_cafe_restore_* جديدة ولا يغيّر إعداد اتصال التطبيق. يجب التحقق من القاعدة الجديدة قبل أن يخطط مسؤول النظام لأي تحويل؛ لا تنفذ pg_restore على قاعدة christo_cafe ولا تحذف بيانات PostgreSQL يدويًا.
- إذا فشل التثبيت أو توقف أثناء ترحيلات قاعدة البيانات أو إنشاء الحسابات، لا تحذف قاعدة البيانات أو install.json ولا تعاود التثبيت فوق الإعداد الجزئي. احتفظ بسجل C:\ProgramData\CHRISTO-CAFE\logs\install.log وملفات PostgreSQL، واطلب مراجعة فنية قبل المتابعة؛ المثبّت يتوقف عمدًا عند اكتشاف تثبيت موجود ولا ينفذ استئنافًا أو تنظيفًا آليًا.
- لإغلاق التطبيق، أغلق نافذة المتصفح. لإيقاف واجهة التطبيق أثناء الصيانة شغّل Stop-ChristoCafe.bat؛ خدمة قاعدة البيانات تظل عاملة ولا تُمس.
- لا تنقل مجلد التثبيت بعد إنشاء الاختصار. لا تستخدم الفلاشة لتشغيل البرنامج يوميًا.

الطابعة:
- ثبّت تعريف Xprinter XP-S200M على جهاز الكاشير واجعلها الطابعة الافتراضية واضبط ورق 80mm.
- الطباعة تستخدم نافذة الطباعة المعتادة في المتصفح. لا يمكن تأكيد الطباعة الفعلية أو درج النقد دون اختبار الجهاز والطابعة الحقيقيين.

استكشاف الأخطاء:
- راجع C:\ProgramData\CHRISTO-CAFE\logs.
- إذا أبلغ المثبّت عن PostgreSQL أو منفذ موجود، توقف ولا تحذف قاعدة البيانات؛ اطلب مراجعة إعدادها ونسخها الاحتياطية أولًا.
- إذا لم يبدأ البرنامج، تأكد من تشغيل خدمة postgresql-x64-16، ثم أعد فتح الاختصار. إذا فشل فحص الصحة، راجع سجلات التشغيل في C:\ProgramData\CHRISTO-CAFE\logs، ولا تقتل عملية أخرى تشغل المنفذ 3100.
- لا يشمل ملف التوزيع بيانات التطوير أو كلمات المرور أو بيانات مبيعات حقيقية.
'@ | Set-Content -LiteralPath (Join-Path $buildPath 'README-INSTALLATION.txt') -Encoding UTF8

  $checksumManifest = Join-Path $buildPath 'SHA256SUMS.txt'
  Get-ChildItem -LiteralPath $buildPath -File -Recurse |
    Where-Object { $_.FullName -ne $checksumManifest } |
    Sort-Object { $_.FullName.Substring($buildPath.Length) } |
    ForEach-Object {
      $relativePath = $_.FullName.Substring($buildPath.Length).TrimStart('\')
      $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
      "$hash  $relativePath"
    } |
    Set-Content -LiteralPath $checksumManifest -Encoding Ascii

  Move-Item -LiteralPath $buildPath -Destination $packagePath
  Write-Host "Created standalone deployment folder: $packagePath"
  Write-Host "Copy this complete folder to the USB drive. Package size: $([Math]::Round((Get-ChildItem -LiteralPath $packagePath -File -Recurse | Measure-Object -Property Length -Sum).Sum / 1GB, 2)) GiB."
} catch {
  if (Test-Path -LiteralPath $buildPath) {
    Remove-Item -LiteralPath $buildPath -Recurse -Force
  }
  throw
}
