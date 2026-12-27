# Replaces embedded Win32 PE icon resources in artifact-built Firefox executables with Zenith icons.
# Keeps artifact builds fast while ensuring Explorer, Start Menu, Taskbar, and installer icons show Zenith.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/patch-icons.ps1
param(
  [string]$DistBin = '',
  [string]$InstGen = '',
  [string]$SeaDir = ''
)
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$brandingDir = Join-Path $firefoxDir 'src\browser\branding\zenith'
$engineDir = Join-Path $firefoxDir '..\engine'
if (-not $DistBin) {
  $DistBin = Join-Path $engineDir 'obj-zenith\dist\bin'
}
if (-not $InstGen) {
  $InstGen = Join-Path $engineDir 'obj-zenith\browser\installer\windows\instgen'
}

if (-not ('ZenithPeIconPatcher' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

public static class ZenithPeIconPatcher {
  const int RT_ICON = 3;
  const int RT_GROUP_ICON = 14;
  const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
  const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020;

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
  static extern IntPtr FindResourceExW(IntPtr hModule, IntPtr lpType, IntPtr lpName, ushort wLanguage);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr LockResource(IntPtr hResData);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

  sealed class GroupEntry {
    public int GroupId;
    public ushort Lang;
    public List<ushort> ExistingIconIds = new List<ushort>();
  }

  public static void ReplaceIconGroups(string exePath, Dictionary<int, string> groupToIco) {
    if (!File.Exists(exePath)) return;

    var existingGroups = new Dictionary<int, GroupEntry>();
    int maxIconId = 0;

    IntPtr hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    if (hMod == IntPtr.Zero) {
      throw new InvalidOperationException("LoadLibraryExW failed for " + exePath + ": win32=" + Marshal.GetLastWin32Error());
    }
    try {
      EnumResourceNamesW(hMod, (IntPtr)RT_ICON, (mod, type, name, lp) => {
        if (((ulong)name >> 16) == 0) {
          int id = (int)name;
          if (id > maxIconId) maxIconId = id;
        }
        return true;
      }, IntPtr.Zero);

      EnumResourceNamesW(hMod, (IntPtr)RT_GROUP_ICON, (mod, type, name, lp) => {
        if (((ulong)name >> 16) != 0) return true;
        int groupId = (int)name;
        if (!groupToIco.ContainsKey(groupId)) return true;

        var langs = new List<ushort>();
        EnumResourceLanguagesW(mod, type, name, (m2, t2, n2, lang, l2) => {
          langs.Add(lang);
          return true;
        }, IntPtr.Zero);
        ushort useLang = langs.Count > 0 ? langs[0] : (ushort)1033;

        var ge = new GroupEntry { GroupId = groupId, Lang = useLang };
        IntPtr hRes = FindResourceExW(mod, (IntPtr)RT_GROUP_ICON, name, useLang);
        if (hRes != IntPtr.Zero) {
          uint sz = SizeofResource(mod, hRes);
          IntPtr hData = LoadResource(mod, hRes);
          IntPtr ptr = LockResource(hData);
          if (ptr != IntPtr.Zero && sz >= 6) {
            byte[] buf = new byte[sz];
            Marshal.Copy(ptr, buf, 0, (int)sz);
            ushort count = BitConverter.ToUInt16(buf, 4);
            for (int i = 0; i < count && 6 + i * 14 + 14 <= sz; i++) {
              ushort iconId = BitConverter.ToUInt16(buf, 6 + i * 14 + 12);
              ge.ExistingIconIds.Add(iconId);
            }
          }
        }
        existingGroups[groupId] = ge;
        return true;
      }, IntPtr.Zero);
    } finally {
      FreeLibrary(hMod);
    }

    if (existingGroups.Count == 0) return;

    // Collect icon IDs referenced by groups we are NOT touching (safety).
    var usedByOtherGroups = new HashSet<ushort>();
    hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    if (hMod != IntPtr.Zero) {
      try {
        EnumResourceNamesW(hMod, (IntPtr)RT_GROUP_ICON, (mod, type, name, lp) => {
          int gid = (((ulong)name >> 16) == 0) ? (int)name : -1;
          if (existingGroups.ContainsKey(gid)) return true;
          EnumResourceLanguagesW(mod, type, name, (m2, t2, n2, lang, l2) => {
            IntPtr hRes = FindResourceExW(m2, (IntPtr)RT_GROUP_ICON, n2, lang);
            if (hRes == IntPtr.Zero) return true;
            uint sz = SizeofResource(m2, hRes);
            IntPtr ptr = LockResource(LoadResource(m2, hRes));
            if (ptr == IntPtr.Zero || sz < 6) return true;
            byte[] buf = new byte[sz];
            Marshal.Copy(ptr, buf, 0, (int)sz);
            ushort count = BitConverter.ToUInt16(buf, 4);
            for (int i = 0; i < count && 6 + i * 14 + 14 <= sz; i++) {
              usedByOtherGroups.Add(BitConverter.ToUInt16(buf, 6 + i * 14 + 12));
            }
            return true;
          }, IntPtr.Zero);
          return true;
        }, IntPtr.Zero);
      } finally {
        FreeLibrary(hMod);
      }
    }

    // Track freeable icon IDs from groups we are replacing (excluding any shared with untouched groups).
    var pool = new Queue<ushort>();
    var seenPool = new HashSet<ushort>();
    foreach (var ge in existingGroups.Values) {
      foreach (var id in ge.ExistingIconIds) {
        if (!usedByOtherGroups.Contains(id) && seenPool.Add(id)) {
          pool.Enqueue(id);
        }
      }
    }
    ushort nextFreshId = (ushort)(maxIconId + 1);

    IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
    if (hUpdate == IntPtr.Zero) {
      throw new InvalidOperationException("BeginUpdateResourceW failed for " + exePath + ": win32=" + Marshal.GetLastWin32Error());
    }
    bool commit = false;
    try {
      // Cache parsed .ico bytes by path so shared icons (e.g. #1 and #32512) share RT_ICON slots cleanly.
      var parsedCache = new Dictionary<string, List<Tuple<ushort, byte[]>>>(StringComparer.OrdinalIgnoreCase);

      foreach (var kv in groupToIco) {
        int groupId = kv.Key;
        string icoPath = kv.Value;
        if (!existingGroups.ContainsKey(groupId) || !File.Exists(icoPath)) continue;
        GroupEntry ge = existingGroups[groupId];

        byte[] ico = File.ReadAllBytes(icoPath);
        if (ico.Length < 6) throw new InvalidDataException("Invalid ICO: " + icoPath);
        ushort count = BitConverter.ToUInt16(ico, 4);

        byte[] grpData = new byte[6 + count * 14];
        Array.Copy(ico, 0, grpData, 0, 6);

        bool hasCached = parsedCache.ContainsKey(icoPath);
        List<Tuple<ushort, byte[]>> cachedSlots = hasCached ? parsedCache[icoPath] : new List<Tuple<ushort, byte[]>>();

        for (int i = 0; i < count; i++) {
          int srcOff = 6 + i * 16;
          int dstOff = 6 + i * 14;
          Array.Copy(ico, srcOff, grpData, dstOff, 12);
          uint bytesInRes = BitConverter.ToUInt32(ico, srcOff + 8);
          uint imgOff = BitConverter.ToUInt32(ico, srcOff + 12);

          ushort iconId;
          if (hasCached) {
            iconId = cachedSlots[i].Item1;
          } else {
            iconId = pool.Count > 0 ? pool.Dequeue() : nextFreshId++;
            byte[] payload = new byte[bytesInRes];
            Array.Copy(ico, (int)imgOff, payload, 0, (int)bytesInRes);
            if (!UpdateResourceW(hUpdate, (IntPtr)RT_ICON, (IntPtr)iconId, ge.Lang, payload, (uint)payload.Length)) {
              throw new InvalidOperationException("UpdateResourceW(RT_ICON #" + iconId + ") failed: win32=" + Marshal.GetLastWin32Error());
            }
            cachedSlots.Add(Tuple.Create(iconId, payload));
          }
          byte[] idBytes = BitConverter.GetBytes(iconId);
          grpData[dstOff + 12] = idBytes[0];
          grpData[dstOff + 13] = idBytes[1];
        }

        if (!hasCached) {
          parsedCache[icoPath] = cachedSlots;
        }

        if (!UpdateResourceW(hUpdate, (IntPtr)RT_GROUP_ICON, (IntPtr)groupId, ge.Lang, grpData, (uint)grpData.Length)) {
          throw new InvalidOperationException("UpdateResourceW(RT_GROUP_ICON #" + groupId + ") failed: win32=" + Marshal.GetLastWin32Error());
        }
      }

      // Remove any leftover unused RT_ICON slots from replaced groups.
      while (pool.Count > 0) {
        ushort staleId = pool.Dequeue();
        UpdateResourceW(hUpdate, (IntPtr)RT_ICON, (IntPtr)staleId, 1033, null, 0);
      }

      commit = true;
    } finally {
      if (!EndUpdateResourceW(hUpdate, !commit)) {
        throw new InvalidOperationException("EndUpdateResourceW failed for " + exePath + ": win32=" + Marshal.GetLastWin32Error());
      }
    }
  }
}
"@
}

$firefoxIco = Join-Path $brandingDir 'firefox.ico'
$firefox64Ico = Join-Path $brandingDir 'firefox64.ico'
$pbmodeIco = Join-Path $brandingDir 'pbmode.ico'
$newwinIco = Join-Path $brandingDir 'newwindow.ico'
$newtabIco = Join-Path $brandingDir 'newtab.ico'
$docIco = Join-Path $brandingDir 'document.ico'
$pdfIco = Join-Path $brandingDir 'document_pdf.ico'

$patched = @()

if (Test-Path -LiteralPath $DistBin) {
  $ffExe = Join-Path $DistBin 'firefox.exe'
  if (Test-Path -LiteralPath $ffExe) {
    $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
    $map[1] = $firefoxIco       # IDI_APPICON
    $map[2] = $docIco           # IDI_DOCUMENT
    $map[3] = $newwinIco        # IDI_NEWWINDOW
    $map[4] = $newtabIco        # IDI_NEWTAB
    $map[5] = $pbmodeIco        # IDI_PBMODE
    $map[6] = $pdfIco           # IDI_DOCUMENT_PDF
    $map[32512] = $firefoxIco   # IDI_APPLICATION
    [ZenithPeIconPatcher]::ReplaceIconGroups($ffExe, $map)
    $patched += $ffExe
  }

  $pbExe = Join-Path $DistBin 'private_browsing.exe'
  if (Test-Path -LiteralPath $pbExe) {
    $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
    $map[1] = $pbmodeIco
    [ZenithPeIconPatcher]::ReplaceIconGroups($pbExe, $map)
    $patched += $pbExe
  }

  $updaterExe = Join-Path $DistBin 'updater.exe'
  if (Test-Path -LiteralPath $updaterExe) {
    $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
    $map[1003] = $firefoxIco
    [ZenithPeIconPatcher]::ReplaceIconGroups($updaterExe, $map)
    $patched += $updaterExe
  }

  $maintExe = Join-Path $DistBin 'maintenanceservice_installer.exe'
  if (Test-Path -LiteralPath $maintExe) {
    $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
    $map[103] = $firefox64Ico
    [ZenithPeIconPatcher]::ReplaceIconGroups($maintExe, $map)
    $patched += $maintExe
  }
}

if (Test-Path -LiteralPath $InstGen) {
  foreach ($name in @('setup.exe', 'setup-stub.exe')) {
    $exe = Join-Path $InstGen $name
    if (Test-Path -LiteralPath $exe) {
      $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
      $map[103] = $firefox64Ico
      $map[1] = $firefox64Ico
      [ZenithPeIconPatcher]::ReplaceIconGroups($exe, $map)
      $patched += $exe
    }
  }
}

if ($SeaDir -and (Test-Path -LiteralPath $SeaDir)) {
  Get-ChildItem -LiteralPath $SeaDir -File -Filter '*.exe' | ForEach-Object {
    $map = New-Object 'System.Collections.Generic.Dictionary[int,string]'
    $map[1] = $firefox64Ico
    $map[103] = $firefox64Ico
    $map[32512] = $firefox64Ico
    [ZenithPeIconPatcher]::ReplaceIconGroups($_.FullName, $map)
    $patched += $_.FullName
  }
}

Write-Output "Patched Zenith PE icons in $($patched.Count) executable(s):"
$patched | ForEach-Object { Write-Output "  $_" }
