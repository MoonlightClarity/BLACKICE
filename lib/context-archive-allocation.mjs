import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const allocationScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ArchiveAllocation {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern uint GetCompressedFileSizeW(string path, out uint high);
  [StructLayout(LayoutKind.Sequential)]
  private struct StandardInfo {
    public long AllocationSize, EndOfFile;
    public uint Links;
    public byte DeletePending, Directory;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int type, out StandardInfo info, uint size);
  public static void List(string root) {
    foreach (var p in Directory.EnumerateFiles(root)) {
      var name=Path.GetFileName(p);
      if (!(name.EndsWith(".txt", StringComparison.Ordinal) || name.EndsWith(".manifest.json", StringComparison.Ordinal))) continue;
      var attributes=File.GetAttributes(p);
      if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
      if ((attributes & (FileAttributes.Compressed | FileAttributes.SparseFile)) == 0) {
        using (var handle=CreateFileW(p,0x80,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero)) {
          StandardInfo info;
          if (!handle.IsInvalid && GetFileInformationByHandleEx(handle,1,out info,(uint)Marshal.SizeOf(typeof(StandardInfo))))
            Console.WriteLine(name + " " + info.AllocationSize);
        }
        continue;
      }
      uint high;
      uint low=GetCompressedFileSizeW(p,out high);
      if (low==UInt32.MaxValue && Marshal.GetLastWin32Error()!=0) continue;
      Console.WriteLine(name + " " + (((ulong)high << 32) | low));
    }
  }
}
'@
[ArchiveAllocation]::List($env:BLACKICE_ALLOCATION_ROOT)
`;

// Win32 stat omits allocated blocks. Read compressed file sizes in a single
// native helper invocation, including for the usual NTFS-compressed archives.
export async function windowsArchiveAllocations(directory) {
  if (process.platform !== 'win32') return null;
  const script = Buffer.from(allocationScript, 'utf16le').toString('base64');
  try {
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      windowsHide: true, env: { ...process.env, BLACKICE_ALLOCATION_ROOT: directory }, maxBuffer: 32 * 1024 * 1024
    });
    const sizes = new Map();
    for (const row of stdout.split(/\r?\n/)) {
      const match = /^([a-f0-9]{64}\.(?:txt|manifest\.json)) (\d+)$/.exec(row);
      if (match) sizes.set(match[1], Number(match[2]));
    }
    return sizes;
  } catch {
    // The preview can still report logical bytes if allocation accounting
    // is unavailable. Never substitute the logical size for physical space.
    return null;
  }
}
