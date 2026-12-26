# Replaces the RT_GROUP_ICON / RT_ICON resources in a Windows PE executable with an .ico file.
# Uses kernel32 UpdateResourceW so no external tool (rcedit / ResourceHacker) is required.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/set-exe-icon.ps1 -ExePath <exe> -IconPath <ico>
param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [Parameter(Mandatory = $true)][string]$IconPath
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ExePath)) { throw "Executable not found: $ExePath" }
if (-not (Test-Path -LiteralPath $IconPath)) { throw "Icon file not found: $IconPath" }

$resolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
$resolvedIco = (Resolve-Path -LiteralPath $IconPath).Path

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class ZenithExeIcon {
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const int RT_ICON = 3;
    const int RT_GROUP_ICON = 14;
    const ushort LANG_EN_US = 1033;
    const int GROUP_ICON_ID = 32512; // IDI_APPLICATION (matches CEF bootstrap.exe)

    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, EnumResLangProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    struct ResEntry {
        public int Type;
        public long Id;
        public string Name;
        public ushort Lang;
    }

    static List<ResEntry> FindExisting(string exePath) {
        var found = new List<ResEntry>();
        IntPtr h = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (h == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "LoadLibraryExW failed");
        try {
            foreach (int typeId in new[] { RT_GROUP_ICON, RT_ICON }) {
                IntPtr t = (IntPtr)typeId;
                EnumResourceNamesW(h, t, delegate(IntPtr hm, IntPtr t2, IntPtr n, IntPtr lp) {
                    long id = (n.ToInt64() >> 16) == 0 ? n.ToInt64() : -1;
                    string name = id >= 0 ? null : Marshal.PtrToStringUni(n);
                    EnumResourceLanguagesW(hm, t2, n, delegate(IntPtr hm2, IntPtr t3, IntPtr n2, ushort lang, IntPtr lp2) {
                        found.Add(new ResEntry { Type = typeId, Id = id, Name = name, Lang = lang });
                        return true;
                    }, IntPtr.Zero);
                    return true;
                }, IntPtr.Zero);
            }
        } finally {
            FreeLibrary(h);
        }
        return found;
    }

    public static int Apply(string exePath, string icoPath) {
        byte[] ico = File.ReadAllBytes(icoPath);
        if (ico.Length < 6) throw new InvalidDataException("Invalid .ico file: too short");
        ushort reserved = BitConverter.ToUInt16(ico, 0);
        ushort type = BitConverter.ToUInt16(ico, 2);
        ushort count = BitConverter.ToUInt16(ico, 4);
        if (reserved != 0 || type != 1 || count == 0) {
            throw new InvalidDataException("Invalid .ico header");
        }
        if (ico.Length < 6 + count * 16) {
            throw new InvalidDataException("Truncated .ico directory");
        }

        // Preserve any existing group icon ID/language (CEF bootstrap.exe uses #32512, lang 1033).
        List<ResEntry> existing = FindExisting(exePath);
        int groupId = GROUP_ICON_ID;
        ushort groupLang = LANG_EN_US;
        foreach (ResEntry e in existing) {
            if (e.Type == RT_GROUP_ICON && e.Id > 0) {
                groupId = (int)e.Id;
                groupLang = e.Lang;
                break;
            }
        }

        IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
        if (hUpdate == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "BeginUpdateResourceW failed");

        bool committed = false;
        try {
            // Clear prior icon resources so no stale sizes or languages remain.
            foreach (ResEntry e in existing) {
                IntPtr namePtr = e.Name == null ? (IntPtr)e.Id : Marshal.StringToHGlobalUni(e.Name);
                try {
                    if (!UpdateResourceW(hUpdate, (IntPtr)e.Type, namePtr, e.Lang, null, 0)) {
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "Failed to remove existing icon resource");
                    }
                } finally {
                    if (e.Name != null) Marshal.FreeHGlobal(namePtr);
                }
            }

            byte[] group = new byte[6 + count * 14];
            Buffer.BlockCopy(ico, 0, group, 0, 6);

            for (int i = 0; i < count; i++) {
                int srcOff = 6 + i * 16;
                int dstOff = 6 + i * 14;
                uint size = BitConverter.ToUInt32(ico, srcOff + 8);
                uint dataOff = BitConverter.ToUInt32(ico, srcOff + 12);
                if (size == 0 || (long)dataOff + size > ico.Length) {
                    throw new InvalidDataException("Invalid .ico entry bounds at index " + i);
                }

                ushort iconId = (ushort)(i + 1);
                byte[] img = new byte[size];
                Buffer.BlockCopy(ico, (int)dataOff, img, 0, (int)size);
                if (!UpdateResourceW(hUpdate, (IntPtr)RT_ICON, (IntPtr)iconId, groupLang, img, size)) {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Failed to write RT_ICON #" + iconId);
                }

                Buffer.BlockCopy(ico, srcOff, group, dstOff, 12);
                group[dstOff + 12] = (byte)(iconId & 0xFF);
                group[dstOff + 13] = (byte)((iconId >> 8) & 0xFF);
            }

            if (!UpdateResourceW(hUpdate, (IntPtr)RT_GROUP_ICON, (IntPtr)groupId, groupLang, group, (uint)group.Length)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Failed to write RT_GROUP_ICON #" + groupId);
            }

            if (!EndUpdateResourceW(hUpdate, false)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "EndUpdateResourceW failed");
            }
            committed = true;
            return count;
        } finally {
            if (!committed) EndUpdateResourceW(hUpdate, true);
        }
    }
}
"@

$written = [ZenithExeIcon]::Apply($resolvedExe, $resolvedIco)
Write-Output "embedded $written icon frame(s) into $resolvedExe"
