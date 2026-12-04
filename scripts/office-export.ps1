
# Fixed helper. Receives one UTF-8 JSON request through stdin.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$components = @{
    docx = @{ Key = 'word'; ProgId = 'Word.Application'; Process = 'WINWORD'; Part = 'word/document.xml'; Mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' }
    xlsx = @{ Key = 'excel'; ProgId = 'Excel.Application'; Process = 'EXCEL'; Part = 'xl/workbook.xml'; Mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' }
    pptx = @{ Key = 'powerpoint'; ProgId = 'PowerPoint.Application'; Process = 'POWERPNT'; Part = 'ppt/presentation.xml'; Mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' }
}

function Send-Reply($Value) {
    [Console]::WriteLine((ConvertTo-Json -InputObject $Value -Compress -Depth 8))
}

function Get-ComponentExecutable($Component) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
        $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::ClassesRoot, $view)
        try {
            $progid = $root.OpenSubKey($Component.ProgId + '\CLSID')
            if (!$progid) { continue }
            try { $id = $progid.GetValue('') } finally { $progid.Dispose() }
            $server = $root.OpenSubKey('CLSID\' + $id + '\LocalServer32')
            if (!$server) { continue }
            try { $command = [Environment]::ExpandEnvironmentVariables([string]$server.GetValue('')) }
            finally { $server.Dispose() }
            if ($command -match '^\s*"?([A-Z]:[^"\r\n]*?\.exe)"?(?:\s|$)') {
                $executable = $Matches[1]
                if ([IO.Path]::GetFileNameWithoutExtension($executable) -eq $Component.Process -and [IO.File]::Exists($executable)) {
                    return $executable
                }
            }
        } finally { $root.Dispose() }
    }
}

function Get-LibreOffice($Candidate) {
    if ($Candidate -notmatch '^[a-z]:[\\/][^:\x00]*[\\/]soffice\.(exe|com)$') { return }
    if (![IO.File]::Exists($Candidate)) { return }
    $dir = [IO.Path]::GetDirectoryName($Candidate)
    $exe = Join-Path $dir 'soffice.exe'
    if (![IO.File]::Exists($exe) -or ![IO.File]::Exists((Join-Path $dir 'soffice.bin'))) { return }
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    if ($version.ProductName -match '^LibreOffice(?:\s|$)') { return $exe }
}

function Get-Detection($Candidates) {
    $microsoft = @{}
    foreach ($item in $components.Values) {
        $microsoft[$item.Key] = [bool](Get-ComponentExecutable $item)
    }
    $lo = $null
    foreach ($path in $Candidates) {
        $lo = Get-LibreOffice $path
        if ($lo) { break }
    }
    return @{ microsoft = $microsoft; libreoffice = $lo }
}

function Read-PackageXml($Entry) {
    if (!$Entry -or $Entry.Length -gt 16000000) { throw 'unsupported' }
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 16000000
    $stream = $Entry.Open()
    try {
        $reader = [Xml.XmlReader]::Create($stream, $settings)
        try {
            $xml = [Xml.XmlDocument]::new()
            $xml.XmlResolver = $null
            $xml.Load($reader)
            return ,$xml
        } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
}

function Confirm-Package($Stream, $Request, $Component) {
    $header = [byte[]]::new(8)
    if ($Stream.Read($header, 0, 8) -ne 8) { throw 'unsupported' }
    $Stream.Position = 0
    if ([BitConverter]::ToString($header) -eq 'D0-CF-11-E0-A1-B1-1A-E1') { throw 'encrypted' }
    if ($header[0] -ne 80 -or $header[1] -ne 75) { throw 'unsupported' }
    Add-Type -AssemblyName System.IO.Compression
    $zip = [IO.Compression.ZipArchive]::new($Stream, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        if ($zip.Entries.Count -gt 10000) { throw 'unsupported' }
        $types = Read-PackageXml ($zip.GetEntry('[Content_Types].xml'))
        $validType = $false
        foreach ($entry in $types.DocumentElement.ChildNodes) {
            if (!$entry.Attributes) { continue }
            $mime = $entry.GetAttribute('ContentType')
            if ($mime -match 'macroEnabled|vbaProject|activeX|oleObject') { throw 'active' }
            if ($entry.GetAttribute('PartName') -eq ('/' + $Component.Part) -and $mime -eq $Component.Mime) {
                $validType = $true
            }
        }
        if (!$validType -or !$zip.GetEntry($Component.Part)) { throw 'unsupported' }

        $total = [long]0
        $metadata = [long]0
        $chartIds = @{}
        $seen = @{}
        foreach ($entry in $zip.Entries) {
            $total += $entry.Length
            if ($total -gt 250000000) { throw 'unsupported' }
            $name = $entry.FullName.Replace('\', '/')
            if ($name.EndsWith('/') -and $entry.Length -eq 0) { continue }
            if ($seen.ContainsKey($name) -or $name -match '(^/|(^|/)\.\.(/|$))') { throw 'unsupported' }
            $seen[$name] = $true
            if ($name -match '(^|/)(vbaProject[^/]*|activeX|embeddings|macrosheets|intlMacrosheets|externalLinks|queryTables|webExtensions)(/|$)' -or
                $name -match '^xl/(connections\.xml|queryTables/)') { throw 'active' }
            if ($name -match '\.rels$') {
                $metadata += $entry.Length
                if ($metadata -gt 48000000) { throw 'unsupported' }
                $relationships = Read-PackageXml $entry
                foreach ($link in $relationships.DocumentElement.ChildNodes) {
                    if (!$link.Attributes) { continue }
                    $kind = $link.GetAttribute('Type')
                    if ($link.GetAttribute('TargetMode') -eq 'External' -and $kind -notmatch '/hyperlink$') { throw 'active' }
                    if ($name -eq 'xl/_rels/workbook.xml.rels' -and $kind -match '/chartsheet$') {
                        $chartIds[$link.GetAttribute('Id')] = $true
                    }
                }
            } elseif ($name -match '^word/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$|^xl/worksheets/[^/]+\.xml$') {
                $metadata += $entry.Length
                if ($metadata -gt 48000000) { throw 'unsupported' }
                $part = Read-PackageXml $entry
                if ($Request.type -eq 'docx') {
                    $fields = @($part.GetElementsByTagName('instrText', '*') | ForEach-Object { $_.InnerText }) -join ''
                    if ($fields -match '\b(DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK)\b') { throw 'active' }
                    foreach ($field in $part.GetElementsByTagName('fldSimple', '*')) {
                        foreach ($attribute in $field.Attributes) {
                            if ($attribute.LocalName -eq 'instr' -and $attribute.Value -match '\b(DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK)\b') { throw 'active' }
                        }
                    }
                } else {
                    foreach ($formula in $part.GetElementsByTagName('f', '*')) {
                        if ($formula.InnerText -match '\b(WEBSERVICE|RTD|DDE)\s*\(|\|[^!]+!') { throw 'active' }
                    }
                }
            }
        }
        if ($Request.type -eq 'xlsx') {
            $book = Read-PackageXml ($zip.GetEntry($Component.Part))
            $visible = 0
            foreach ($sheet in $book.GetElementsByTagName('sheet', '*')) {
                if ($sheet.GetAttribute('state') -in @('hidden','veryHidden')) { continue }
                $relation = @($sheet.Attributes | Where-Object { $_.LocalName -eq 'id' })[0]
                if ($relation -and $chartIds.ContainsKey($relation.Value)) {
                    if ($Request.engine -eq 'libreoffice') { throw 'chartsheets' }
                } else {
                    $visible++
                }
            }
            if (!$visible) { throw 'worksheets' }
        }
    } finally { $zip.Dispose() }
}

function Test-SessionEmpty($App, $Type) {
    if ($App.ProtectedViewWindows.Count -gt 0) { return $false }
    switch ($Type) {
        docx { return $App.Documents.Count -eq 0 }
        xlsx { return $App.Workbooks.Count -eq 0 }
        pptx { return $App.Presentations.Count -eq 0 }
    }
}

function Release-Com($Value) {
    if ($Value -and [Runtime.InteropServices.Marshal]::IsComObject($Value)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($Value)
    }
}

function Get-OfficeDiagnostic($Operation, $Record) {
    $exception = $Record.Exception
    $chain = @()
    for ($index = 0; $exception -and $index -lt 4; $index++) {
        $chain += @{
            type = $exception.GetType().FullName
            hresult = '0x' + $exception.HResult.ToString('X8')
        }
        $exception = $exception.InnerException
    }
    $frames = @()
    foreach ($line in ($Record.ScriptStackTrace -split '\r?\n')) {
        if ($line -match '^at ([A-Za-z0-9_.:<>-]+), .*: line ([0-9]+)$') {
            $frames += $Matches[1] + ':' + $Matches[2]
        }
    }
    return @{
        operation = $Operation
        line = $Record.InvocationInfo.ScriptLineNumber
        stack = @($frames | Select-Object -First 5)
        exceptions = $chain
    }
}

function Invoke-CleanupStep($State, $Operation, [scriptblock]$Action) {
    try { $null = & $Action }
    catch { $null = $State.cleanup.Add((Get-OfficeDiagnostic $Operation $_)) }
}

. (Join-Path $PSScriptRoot 'office-com.ps1')

function Test-ExportedPdf($Request, $State) {
    $State.exported = $true
    Send-Reply @{ stage = 'validating' }
    if (![IO.File]::Exists($Request.output) -or !$Request.validateOutput) { throw 'output' }
    Send-Reply @{ kind = 'export-ready' }
    $validation = [Console]::ReadLine() | ConvertFrom-Json
    if ($validation.ok -ne $true) { throw 'output' }
    $State.validated = $true
}

function Invoke-Microsoft($Request, $Component, $State) {
    $registered = Get-ComponentExecutable $Component
    if (!$registered) { throw 'missing' }
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if (@(Get-Process -Name $Component.Process -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session).Count) { throw 'session' }
    $started = [DateTime]::Now
    $app = $null
    $document = $null
    $collection = $null
    $wordOptions = $null
    $owned = $false
    $ownsDocument = $false
    $closedDocument = $false
    $oldSecurity = $null
    $oldAlerts = $null
    $oldLinks = $null
    $oldEvents = $null
    $stage = 'startup'
    $operation = 'Application.Activate'
    try {
        # Activation, not GetActiveObject. PowerPoint can still be single-instance.
        $app = New-Object -ComObject $Component.ProgId
        $operation = 'Application.VerifyOwnership'
        $current = @(Get-Process -Name $Component.Process -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
        if ($current.Count -ne 1 -or $current[0].StartTime -lt $started -or $current[0].Path -ne $registered -or
            !(Test-SessionEmpty $app $Request.type)) { throw 'session' }
        if ($Request.type -ne 'pptx') {
            if ($app.Visible -or $app.UserControl) { throw 'session' }
            $owned = $true
        }
        $operation = 'Application.Configure'
        $oldSecurity = $app.AutomationSecurity
        $app.AutomationSecurity = 3
        $oldAlerts = $app.DisplayAlerts
        if ($Request.type -eq 'pptx') { $app.DisplayAlerts = 1 } else { $app.DisplayAlerts = 0 }
        $stage = 'open'
        $operation = 'Document.Open'
        $missing = [Type]::Missing
        $noPassword = [Guid]::NewGuid().ToString('N').Substring(0, 12)
        switch ($Request.type) {
            docx {
                $wordOptions = $app.Options
                $oldLinks = $wordOptions.UpdateLinksAtOpen
                $wordOptions.UpdateLinksAtOpen = $false
                $collection = $app.Documents
                $document = Open-WordReadOnly $collection $Request.input $noPassword
            }
            xlsx {
                $oldLinks = $app.AskToUpdateLinks
                $oldEvents = $app.EnableEvents
                $app.AskToUpdateLinks = $false
                $app.EnableEvents = $false
                $collection = $app.Workbooks
                $openArguments = [object[]]@([string]$Request.input, 0, $true, $missing, $noPassword, $noPassword, $true,
                    $missing, $missing, $false, $false, $missing, $false, $missing, 0)
                $document = Invoke-OfficeMethod $collection 'Open' $openArguments
            }
            pptx {
                $collection = $app.Presentations
                $document = Invoke-OfficeMethod $collection 'Open' @([string]$Request.input, -1, 0, 0)
            }
        }
        $operation = 'Document.VerifyReadOnly'
        if (!$document) { throw 'blocked' }
        if ($document.FullName -ne $Request.input) { throw 'session' }
        $ownsDocument = $true
        if (!$document.ReadOnly -or $app.ProtectedViewWindows.Count -gt 0) { throw 'blocked' }
        $State.opened = $true
        $stage = 'export'
        Send-Reply @{ stage = 'exporting' }
        switch ($Request.type) {
            docx {
                $operation = 'Word.ExportAsFixedFormat'
                $null = Invoke-OfficeMethod $document 'ExportAsFixedFormat' @([string]$Request.output, 17, $false)
            }
            xlsx {
                $operation = 'Excel.PrepareVisibleWorksheets'
                foreach ($chart in $document.Charts) {
                    if ($chart.Visible -eq -1) { $chart.Visible = 0 }
                    Release-Com $chart
                }
                $operation = 'Excel.ExportAsFixedFormat'
                $null = Invoke-OfficeMethod $document 'ExportAsFixedFormat' @(0, [string]$Request.output, 0, $true, $false)
            }
            pptx {
                $operation = 'PowerPoint.ExportAsFixedFormat'
                $nullRange = [Runtime.InteropServices.DispatchWrapper]::new($null)
                $null = Invoke-OfficeMethod $document 'ExportAsFixedFormat' @([string]$Request.output, 2, 1, 0, 1, 1, 0, $nullRange, 1)
            }
        }
        $stage = 'output'
        $operation = 'PDF.Validate'
        Test-ExportedPdf $Request $State
    } catch {
        $State.primary = if ($_.Exception.Message -in @('session','blocked','missing','output','worksheets')) { $_.Exception.Message } else { $stage }
        $State.failure = Get-OfficeDiagnostic $operation $_
    } finally {
        if ($ownsDocument) {
            Send-Reply @{ stage = 'closing' }
            try {
                Close-OwnedDocument $document $Request.type
                $closedDocument = $true
            } catch {
                $null = $State.cleanup.Add((Get-OfficeDiagnostic 'Document.Close' $_))
            }
        }
        Send-Reply @{ stage = 'releasing' }
        if ($document) { Invoke-CleanupStep $State 'Document.Release' { Release-Com $document } }
        if ($collection) { Invoke-CleanupStep $State 'Collection.Release' { Release-Com $collection } }
        if ($null -ne $oldLinks -and $Request.type -eq 'docx') {
            Invoke-CleanupStep $State 'Word.RestoreLinkUpdates' { $wordOptions.UpdateLinksAtOpen = $oldLinks }
        }
        if ($wordOptions) { Invoke-CleanupStep $State 'Word.Options.Release' { Release-Com $wordOptions } }
        if ($app) {
            if ($null -ne $oldLinks -and $Request.type -eq 'xlsx') {
                Invoke-CleanupStep $State 'Excel.RestoreLinkUpdates' { $app.AskToUpdateLinks = $oldLinks }
            }
            if ($null -ne $oldEvents) { Invoke-CleanupStep $State 'Excel.RestoreEvents' { $app.EnableEvents = $oldEvents } }
            if ($null -ne $oldSecurity) { Invoke-CleanupStep $State 'Application.RestoreMacroSecurity' { $app.AutomationSecurity = $oldSecurity } }
            if ($null -ne $oldAlerts) { Invoke-CleanupStep $State 'Application.RestoreAlerts' { $app.DisplayAlerts = $oldAlerts } }
            if ($owned -and (!$ownsDocument -or $closedDocument)) {
                Invoke-CleanupStep $State 'Application.Quit' {
                    if (!$app.Visible -and !$app.UserControl -and (Test-SessionEmpty $app $Request.type)) {
                        if ($Request.type -eq 'docx') { $null = Invoke-OfficeMethod $app 'Quit' @([int]0, [int]1, $false) -ByRef }
                        else { $null = Invoke-OfficeMethod $app 'Quit' @() }
                    }
                }
            }
            Invoke-CleanupStep $State 'Application.Release' { Release-Com $app }
        }
    }
}


function Invoke-LibreOffice($Request) {
    $exe = Get-LibreOffice $Request.executable
    if (!$exe) { throw 'missing' }
    [IO.File]::Copy($Request.input, $Request.staged)
    Add-Type -Path (Join-Path $PSScriptRoot 'office-job.cs')
    Send-Reply @{ stage = 'exporting' }
    $exit = [LocalOfficeJob]::Run($exe, [string[]]$Request.arguments, [IO.Path]::GetDirectoryName($Request.staged))
    if ($exit -ne 0) { throw 'export' }
}

$state = @{
    opened = $false; exported = $false; validated = $false
    primary = $null; failure = $null
    cleanup = [Collections.Generic.List[object]]::new()
}
$request = $null
$component = $null
$operation = 'Helper.Request'
try {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    if ($request.action -eq 'detect') {
        Send-Reply @{ kind = 'result'; value = (Get-Detection $request.paths) }
        exit 0
    }
    if ($request.action -eq 'probe') {
        Send-Reply @{ kind = 'result'; value = (Get-LibreOffice $request.executable) }
        exit 0
    }
    if ($request.action -ne 'convert' -or !$components.ContainsKey([string]$request.type)) { throw 'unsupported' }
    $component = $components[$request.type]
    Send-Reply @{ stage = 'opening' }
    $operation = 'Source.Preflight'
    $source = [IO.File]::Open($request.input, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if ($source.Length -gt 50000000) { throw 'unsupported' }
        $origin = Get-Item -LiteralPath $request.input -Stream Zone.Identifier -ErrorAction SilentlyContinue
        if ($origin) {
            $zone = Get-Content -LiteralPath $request.input -Stream Zone.Identifier -Raw
            if ($zone -notmatch '(?im)^\s*ZoneId\s*=\s*[0-2]\s*$') { throw 'blocked' }
        }
        try { Confirm-Package $source $request $component }
        catch {
            if ($_.Exception.Message -in @('encrypted','active','worksheets','chartsheets','blocked')) { throw }
            $state.failure = Get-OfficeDiagnostic $operation $_
            throw 'unsupported'
        }
        if ($request.engine -eq 'libreoffice') {
            $operation = 'LibreOffice.Export'
            Invoke-LibreOffice $request
            $state.opened = $true
        } elseif ($request.engine -ne 'microsoft') { throw 'missing' }
    } finally {
        Invoke-CleanupStep $state 'Source.Release' { $source.Dispose() }
    }
    if ($request.engine -eq 'microsoft') {
        $operation = 'Microsoft.Convert'
        Invoke-Microsoft $request $component $state
    } else {
        $operation = 'PDF.Validate'
        Test-ExportedPdf $request $state
    }
} catch {
    $code = $_.Exception.Message
    if ($code -notin @('unsupported','encrypted','blocked','active','chartsheets','worksheets','session','startup','missing','output','open','export')) {
        $code = 'export'
    }
    if (!$state.primary) { $state.primary = $code }
    if (!$state.failure) { $state.failure = Get-OfficeDiagnostic $operation $_ }
}
if ($request.action -ne 'convert') {
    Send-Reply @{ kind = 'result'; error = $state.primary }
    exit 1
}
$outcome = if ($state.primary -or !$state.validated) { 'export-failed' }
    elseif ($state.cleanup.Count) { 'exported-with-cleanup-warning' }
    else { 'exported' }
Send-Reply @{ kind = 'conversion-result'; value = @{
    outcome = $outcome; engine = $request.engine; application = $component.Key
    opened = $state.opened; exported = $state.exported; validated = $state.validated
    primary = $state.primary; failure = $state.failure; cleanup = $state.cleanup.ToArray()
} }

