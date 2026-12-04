function Invoke-OfficeMethod($Target, [string]$Method, [object[]]$Arguments, [switch]$ByRef, [string[]]$ArgumentNames) {
    $modifiers = $null
    if ($ByRef) {
        $modifier = [Reflection.ParameterModifier]::new($Arguments.Length)
        for ($index = 0; $index -lt $Arguments.Length; $index++) { $modifier.set_Item($index, $true) }
        $modifiers = [Reflection.ParameterModifier[]]@($modifier)
    }
    return $Target.GetType().InvokeMember($Method, [Reflection.BindingFlags]::InvokeMethod,
        $null, $Target, $Arguments, $modifiers, [Globalization.CultureInfo]::GetCultureInfo('en-US'), $ArgumentNames)
}

function Close-OwnedDocument($Document, $Type) {
    switch ($Type) {
        docx { $null = Invoke-OfficeMethod $Document 'Close' @([int]0, [int]1, $false) -ByRef }
        xlsx { $null = Invoke-OfficeMethod $Document 'Close' @($false, [Type]::Missing, $false) }
        pptx {
            $Document.Saved = -1
            $null = Invoke-OfficeMethod $Document 'Close' @()
        }
    }
}

function Open-WordReadOnly($Documents, [string]$FileName, [string]$NoPassword) {
    # Bind only explicit settings by name. Word versions expose different
    # positional Open signatures, and omitted values need no ByRef wrapping.
    $names = [string[]]@('FileName', 'ConfirmConversions', 'ReadOnly', 'AddToRecentFiles',
        'PasswordDocument', 'WritePasswordDocument', 'Revert', 'Visible', 'OpenAndRepair', 'NoEncodingDialog')
    $values = [object[]]@($FileName, $false, $true, $false, $NoPassword, $NoPassword, $false, $false, $false, $true)
    return Invoke-OfficeMethod $Documents 'OpenNoRepairDialog' $values -ByRef -ArgumentNames $names
}
