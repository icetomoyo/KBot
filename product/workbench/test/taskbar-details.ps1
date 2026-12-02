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
$window = $process.MainWindowHandle
if ($window -eq 0) { throw 'No visible application window' }
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@{
    executableName = [IO.Path]::GetFileName($process.Path)
    productName = $process.MainModule.FileVersionInfo.ProductName
    appId = [TaskbarDetails]::Read($window,5)
    command = [TaskbarDetails]::Read($window,2)
    icon = [TaskbarDetails]::Read($window,3)
    name = [TaskbarDetails]::Read($window,4)
} | ConvertTo-Json -Compress
