param([Parameter(Mandatory)][int]$ProcessId)
$ErrorActionPreference = 'Stop'

# Read the HWND's property store, the same metadata Explorer uses for its button.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskbarDetails {
    [StructLayout(LayoutKind.Sequential)]
    struct Key { public Guid format; public uint id; }
    [StructLayout(LayoutKind.Explicit, Size=24)]
    struct Variant {
        [FieldOffset(0)] public ushort type;
        [FieldOffset(8)] public IntPtr value;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(ref Key key, out Variant value);
    }
    [DllImport("shell32.dll", PreserveSig=false)]
    static extern void SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref Variant value);
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder s, int n);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder s, int n);
    public static string Title(IntPtr hwnd) {
        var text = new System.Text.StringBuilder(256);
        GetWindowText(hwnd, text, text.Capacity);
        return text.ToString();
    }
    public static IntPtr FindMainWindow(int targetPid, IntPtr fallback) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hwnd, _) => {
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if ((int)pid != targetPid || !IsWindowVisible(hwnd)) return true;
            var cls = new System.Text.StringBuilder(64);
            GetClassName(hwnd, cls, cls.Capacity);
            if (cls.ToString().StartsWith("Chrome_WidgetWin_")) { found = hwnd; return false; }
            return true;
        }, IntPtr.Zero);
        return found != IntPtr.Zero ? found : fallback;
    }
    public static string Read(IntPtr window, uint id) {
        var iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        SHGetPropertyStoreForWindow(window, ref iid, out store);
        try {
            var key = new Key {format=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), id=id};
            Variant value;
            store.GetValue(ref key, out value);
            try { return value.type == 31 ? Marshal.PtrToStringUni(value.value) : null; }
            finally { PropVariantClear(ref value); }
        } finally { Marshal.ReleaseComObject(store); }
    }
}
'@
$process = Get-Process -Id $ProcessId
$window = [TaskbarDetails]::FindMainWindow($ProcessId, $process.MainWindowHandle)
if ($window -eq 0) { throw 'No visible application window' }
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@{
    executableName = [IO.Path]::GetFileName($process.Path)
    productName = $process.MainModule.FileVersionInfo.ProductName
    title = [TaskbarDetails]::Title($window)
    appId = [TaskbarDetails]::Read($window,5)
    command = [TaskbarDetails]::Read($window,2)
    icon = [TaskbarDetails]::Read($window,3)
    name = [TaskbarDetails]::Read($window,4)
} | ConvertTo-Json -Compress
