param([int]$AppProcess, [string]$FilePath)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace KBotTest -Name Picker -MemberDefinition @'
[DllImport("user32.dll", CharSet=CharSet.Unicode)]
public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
public static IntPtr NextPicker(IntPtr after) { return FindWindowEx(IntPtr.Zero, after, "#32770", null); }
[DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
public delegate bool Visit(IntPtr child, IntPtr arg);
[DllImport("user32.dll")]
public static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr arg);
[DllImport("user32.dll")]
public static extern int GetDlgCtrlID(IntPtr child);
[DllImport("user32.dll", CharSet=CharSet.Unicode)]
public static extern int GetClassName(IntPtr child, System.Text.StringBuilder name, int length);
public static IntPtr Descendant(IntPtr parent, int id, string cls) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr child, IntPtr arg) {
        var name = new System.Text.StringBuilder(60);
        GetClassName(child, name, name.Capacity);
        if ((id < 0 || GetDlgCtrlID(child) == id) && (cls == null || cls == name.ToString())) {
            found = child; return false;
        }
        return true;
    }, IntPtr.Zero);
    return found;
}
[DllImport("user32.dll", CharSet=CharSet.Unicode)]
public static extern IntPtr SendMessage(IntPtr window, uint msg, IntPtr arg, string text);
[DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
public static extern IntPtr ReadText(IntPtr window, uint msg, IntPtr size, System.Text.StringBuilder text);
[DllImport("user32.dll")]
public static extern bool IsWindow(IntPtr window);
[DllImport("user32.dll")]
public static extern bool IsWindowEnabled(IntPtr window);
[DllImport("user32.dll")]
public static extern bool PostMessage(IntPtr window, uint msg, IntPtr arg, IntPtr source);
'@
$end = [DateTime]::UtcNow.AddSeconds(8)
do {
    $window = [IntPtr]::Zero
    while (($window = [KBotTest.Picker]::NextPicker($window)) -ne [IntPtr]::Zero) {
        [uint32]$owner = 0
        [void][KBotTest.Picker]::GetWindowThreadProcessId($window, [ref]$owner)
        if ($owner -ne $AppProcess) { continue }
        $name = [KBotTest.Picker]::Descendant($window, 1148, 'ComboBoxEx32')
        if ($name -eq [IntPtr]::Zero) {$name = [KBotTest.Picker]::Descendant($window, 1148, 'ComboBox')}
        $open = [KBotTest.Picker]::Descendant($window, 1, 'Button')
        $seen = "name=$name ok=$open"
        if ($open -eq [IntPtr]::Zero) { continue }
        $edit = [KBotTest.Picker]::Descendant($window, 1148, 'Edit')
        if ($edit -eq [IntPtr]::Zero -and $name -ne [IntPtr]::Zero) { $edit = [KBotTest.Picker]::Descendant($name, -1, 'Edit') }
        $seen += " edit=$edit"
        if ($edit -eq [IntPtr]::Zero) { continue }
        # WM_SETTEXT clears the filename. EM_REPLACESEL raises the native text-change
        # notification. WM_COMMAND/IDOK confirms only the isolated instance's picker.
        [void][KBotTest.Picker]::SendMessage($edit, 12, [IntPtr]::Zero, '')
        [void][KBotTest.Picker]::SendMessage($edit, 194, [IntPtr]::Zero, $FilePath)
        # The shell can still be populating this edit when its HWND first appears.
        Start-Sleep -Milliseconds 180
        $value = [System.Text.StringBuilder]::new($FilePath.Length + 2)
        [void][KBotTest.Picker]::ReadText($edit, 13, [IntPtr]$value.Capacity, $value)
        if ($value.ToString() -ne $FilePath -or ![KBotTest.Picker]::IsWindowEnabled($open)) { continue }
        if (![KBotTest.Picker]::PostMessage($window, 273, [IntPtr]1, $open)) { throw 'Cannot confirm file' }
        for ($i = 0; $i -lt 15; $i++) {
            if (![KBotTest.Picker]::IsWindow($window)) { return }
            Start-Sleep -Milliseconds 60
        }
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $end)
throw "File picker controls did not appear in the test process ($seen)"
