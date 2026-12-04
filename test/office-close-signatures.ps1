
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/office-com.ps1')
Add-Type @"
public sealed class WordOpenFixture
{
    public bool SafeOptions;
    public object OpenNoRepairDialog(ref object FileName, ref object OpenAndRepair, ref object NoEncodingDialog,
        ref object AddToRecentFiles, ref object PasswordDocument, ref object WritePasswordDocument,
        ref object Revert, ref object Visible, ref object ConfirmConversions, ref object ReadOnly)
    {
        SafeOptions = (string)FileName == "fixture.docx" && (bool)ReadOnly &&
            !(bool)ConfirmConversions && !(bool)AddToRecentFiles && !(bool)Revert &&
            !(bool)Visible && !(bool)OpenAndRepair && (bool)NoEncodingDialog &&
            (string)PasswordDocument == "fixture-sentinel" && (string)WritePasswordDocument == "fixture-sentinel";
        return this;
    }
}
public sealed class WordCloseFixture
{
    public bool Closed;
    public void Close(ref object saveChanges, ref object originalFormat, ref object routeDocument)
    {
        Closed = (int)saveChanges == 0 && (int)originalFormat == 1 && (bool)routeDocument == false;
    }
}
public sealed class ExcelCloseFixture
{
    public bool Closed;
    public void Close(object saveChanges, object filename = null, object routeWorkbook = null)
    {
        Closed = (bool)saveChanges == false && filename == null && (bool)routeWorkbook == false;
    }
}
public sealed class PowerPointCloseFixture
{
    public bool Closed;
    public int Saved;
    public void Close() { Closed = Saved == -1; }
}
"@
$word = [WordCloseFixture]::new()
$excel = [ExcelCloseFixture]::new()
$powerpoint = [PowerPointCloseFixture]::new()
$unexpected = @(
    Close-OwnedDocument $word 'docx'
    Close-OwnedDocument $excel 'xlsx'
    Close-OwnedDocument $powerpoint 'pptx'
)
if (!$word.Closed -or !$excel.Closed -or !$powerpoint.Closed -or $unexpected.Count) {
    throw 'Application close arguments were incorrect or emitted unexpected output.'
}


$documents = [WordOpenFixture]::new()
$opened = Open-WordReadOnly $documents 'fixture.docx' 'fixture-sentinel'
if (!$documents.SafeOptions -or ![Object]::ReferenceEquals($documents, $opened)) {
    throw 'Word open did not bind its read-only settings by name.'
}