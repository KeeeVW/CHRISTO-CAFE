import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

export type InstalledPrinter = { name: string; driverName: string | null; portName: string | null; status: string | null };

/**
 * Sends raw ESC/POS bytes to a Windows printer queue through the print spooler (RAW data
 * type, so the printer driver passes the bytes through unchanged). No browser print window.
 *
 * Windows only. For automated tests, CHRISTO_CAFE_PRINT_TO_DIR makes it write each job to a
 * file in that folder instead of printing.
 */
const RAW_PRINTER_SOURCE = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace ChristoCafe {
  public static class RawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DocInfo {
      [MarshalAs(UnmanagedType.LPWStr)] public string Name;
      [MarshalAs(UnmanagedType.LPWStr)] public string OutputFile;
      [MarshalAs(UnmanagedType.LPWStr)] public string DataType;
    }
    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr handle);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int StartDocPrinter(IntPtr handle, int level, [In] DocInfo info);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);

    public static void Send(string printer, byte[] data, string documentName) {
      IntPtr handle;
      if (!OpenPrinter(printer, out handle, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "PRINTER_NOT_FOUND");
      try {
        DocInfo info = new DocInfo();
        info.Name = documentName;
        info.DataType = "RAW";
        if (StartDocPrinter(handle, 1, info) == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "START_FAILED");
        try {
          if (!StartPagePrinter(handle)) throw new Win32Exception(Marshal.GetLastWin32Error(), "START_FAILED");
          int written;
          if (!WritePrinter(handle, data, data.Length, out written) || written != data.Length) throw new Win32Exception(Marshal.GetLastWin32Error(), "WRITE_FAILED");
          EndPagePrinter(handle);
        } finally {
          EndDocPrinter(handle);
        }
      } finally {
        ClosePrinter(handle);
      }
    }
  }
}
`;

// Parameters arrive in environment variables, so printer names never need command-line quoting.
const SEND_SCRIPT = `
$ErrorActionPreference = 'Stop'
$dll = $env:CC_PRINT_DLL
$loaded = $false
if (Test-Path -LiteralPath $dll) { try { Add-Type -LiteralPath $dll; $loaded = $true } catch { } }
if (-not $loaded) {
  $temporary = "$dll.$PID.tmp"
  Add-Type -TypeDefinition $env:CC_PRINT_SOURCE -OutputAssembly $temporary -OutputType Library
  try { Move-Item -LiteralPath $temporary -Destination $dll -Force } catch { }
  if (Test-Path -LiteralPath $dll) { Add-Type -LiteralPath $dll } else { Add-Type -LiteralPath $temporary }
}
try {
  [ChristoCafe.RawPrinter]::Send($env:CC_PRINTER, [IO.File]::ReadAllBytes($env:CC_PRINT_FILE), 'CHRISTO CAFE receipt')
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  [Console]::Error.WriteLine($inner.Message)
  exit 2
}
`;

const LIST_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
@(Get-Printer | Select-Object Name, DriverName, PortName, @{ Name = 'Status'; Expression = { [string]$_.PrinterStatus } }) | ConvertTo-Json -Compress
`;

function encoded(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function powershellPath(): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function runPowershell(script: string, env: Record<string, string>, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(script)],
      { env: { ...process.env, ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const message = String(stderr || '').trim() || error.message;
          reject(Object.assign(new Error(message), { timedOut: error.killed === true }));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

@Injectable()
export class PrinterService {
  /** Jobs go out one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve();

  async listPrinters(): Promise<InstalledPrinter[]> {
    if (process.env.CHRISTO_CAFE_PRINT_TO_DIR) {
      return [{ name: 'Test receipt printer', driverName: 'File output (tests)', portName: null, status: 'Normal' }];
    }
    if (process.platform !== 'win32') return [];
    try {
      const output = (await runPowershell(LIST_SCRIPT, {}, 30_000)).trim();
      if (!output) return [];
      const parsed = JSON.parse(output) as unknown;
      const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Record<string, unknown>>;
      return rows
        .filter((row) => typeof row.Name === 'string')
        .map((row) => ({
          name: String(row.Name),
          driverName: typeof row.DriverName === 'string' ? row.DriverName : null,
          portName: typeof row.PortName === 'string' ? row.PortName : null,
          status: typeof row.Status === 'string' ? row.Status : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      throw new ServiceUnavailableException('Could not read the list of Windows printers');
    }
  }

  send(printerName: string, data: Buffer): Promise<void> {
    const job = this.queue.then(() => this.sendNow(printerName, data));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async sendNow(printerName: string, data: Buffer): Promise<void> {
    const testDirectory = process.env.CHRISTO_CAFE_PRINT_TO_DIR;
    if (testDirectory) {
      await mkdir(testDirectory, { recursive: true });
      await writeFile(join(testDirectory, `${Date.now()}-${randomUUID()}.bin`), data);
      return;
    }
    if (process.platform !== 'win32') throw new ServiceUnavailableException('Direct printing works on Windows only');

    const folder = join(tmpdir(), 'christo-cafe-print');
    await mkdir(folder, { recursive: true });
    const file = join(folder, `${randomUUID()}.bin`);
    await writeFile(file, data);
    try {
      await runPowershell(SEND_SCRIPT, {
        CC_PRINTER: printerName,
        CC_PRINT_FILE: file,
        CC_PRINT_DLL: join(folder, 'ChristoCafe.RawPrinter.v1.dll'),
        CC_PRINT_SOURCE: RAW_PRINTER_SOURCE,
      }, 60_000);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (/PRINTER_NOT_FOUND/.test(message)) {
        throw new ServiceUnavailableException(`The receipt printer "${printerName}" was not found in Windows. Check that it is installed and turned on, or choose it again in Settings.`);
      }
      if ((cause as { timedOut?: boolean }).timedOut) {
        throw new ServiceUnavailableException('The receipt printer did not respond. Check that it is turned on, has paper and is connected.');
      }
      throw new ServiceUnavailableException('The receipt could not be sent to the printer. Check that it is turned on, has paper and is connected.');
    } finally {
      await rm(file, { force: true });
    }
  }
}
