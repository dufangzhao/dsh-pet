import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

const commandVariable = 'PET_AGENT_SHELL_COMMAND';
const commandEntry = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $petCommand = $env:${commandVariable}; [Environment]::SetEnvironmentVariable('${commandVariable}', $null); . ([ScriptBlock]::Create($petCommand))`;

// Run the supervisor outside the Job so it can attest that all members exited.
// Win32 assigns the shell at creation time. The shell inherits only its own stdio.
const supervisor = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class PetAgentShellJob {
  const uint KillOnJobClose = 0x2000;
  const uint CreateNoWindow = 0x08000000;
  const uint ExtendedStartupInfo = 0x00080000;
  const int HandleList = 0x00020002;
  const int JobList = 0x0002000d;

  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint Priority, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic;
    public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
    public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
    public int Size;
    public IntPtr Reserved, Desktop, Title;
    public int X, Y, Width, Height, CharsX, CharsY, Fill, Flags;
    public short ShowWindow, ReservedSize;
    public IntPtr ReservedBytes, Input, Output, Error, Attributes;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr Process, Thread;
    public uint ProcessId, ThreadId;
  }

  [DllImport("kernel32.dll", SetLastError=true, ExactSpelling=true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, int size, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer, int size, IntPtr read, IntPtr available, IntPtr left);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr attributes, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr bytes);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr bytes, IntPtr previous, IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
  static extern bool CreateProcessW(string exe, StringBuilder args, IntPtr processSecurity, IntPtr threadSecurity,
    bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo start, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("msvcrt.dll", EntryPoint="_get_osfhandle")] static extern IntPtr GetDescriptorHandle(int fd);

  static void Check(bool ok) {
    if (!ok) throw new Win32Exception();
  }

  static bool StopRequested() {
    var pipe = GetStdHandle(-10);
    if (PeekNamedPipe(pipe, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero)) return false;
    int error = Marshal.GetLastWin32Error();
    if (error == 109 || error == 232 || error == 233) return true; // The host closed its control pipe.
    throw new Win32Exception(error);
  }

  static IntPtr Launch(IntPtr job, string command) {
    using (var input = CreateFileW("NUL", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
      Check(!input.IsInvalid);
      var standard = new[] { input.DangerousGetHandle(), GetStdHandle(-11), GetStdHandle(-12) };
      foreach (var handle in standard) Check(SetHandleInformation(handle, 1, 1));
      var handles = GCHandle.Alloc(standard, GCHandleType.Pinned);
      var jobs = GCHandle.Alloc(new[] { job }, GCHandleType.Pinned);
      var bytes = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref bytes);
      var list = Marshal.AllocHGlobal(bytes);
      try {
        Check(InitializeProcThreadAttributeList(list, 2, 0, ref bytes));
        try {
          Check(UpdateProcThreadAttribute(list, 0, new IntPtr(HandleList), handles.AddrOfPinnedObject(),
            new IntPtr(standard.Length * IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
          Check(UpdateProcThreadAttribute(list, 0, new IntPtr(JobList), jobs.AddrOfPinnedObject(),
            new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
          var startup = new StartupInfo {
            Size = Marshal.SizeOf(typeof(StartupInfo)), Flags = 0x100, // STARTF_USESTDHANDLES
            Input = standard[0], Output = standard[1], Error = standard[2], Attributes = list
          };
          string exe;
          using (var own = Process.GetCurrentProcess()) exe = own.MainModule.FileName;
          var args = new StringBuilder("\"" + exe + "\" -NoProfile -NonInteractive -Command \"" + command + "\"");
          if (StopRequested()) return IntPtr.Zero;
          ProcessInfo child;
          Check(CreateProcessW(exe, args, IntPtr.Zero, IntPtr.Zero, true, CreateNoWindow | ExtendedStartupInfo,
            IntPtr.Zero, null, ref startup, out child));
          CloseHandle(child.Thread);
          return child.Process;
        } finally { DeleteProcThreadAttributeList(list); }
      } finally {
        Marshal.FreeHGlobal(list);
        jobs.Free();
        handles.Free();
      }
    }
  }

  static uint Drain(IntPtr job, IntPtr process) {
    uint code = 0;
    bool stopping = false;
    try {
      for (;;) {
        if (process != IntPtr.Zero) {
          uint state = WaitForSingleObject(process, 0);
          if (state == 0) {
            Check(GetExitCodeProcess(process, out code));
            Check(CloseHandle(process));
            process = IntPtr.Zero;
          } else Check(state == 258); // WAIT_TIMEOUT
        }
        Accounting accounting;
        Check(QueryInformationJobObject(job, 1, out accounting, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
        if (process == IntPtr.Zero && accounting.ActiveProcesses == 0) return code;
        if (!stopping && StopRequested()) {
          Check(TerminateJobObject(job, 1));
          stopping = true;
        }
        Thread.Sleep(25);
      }
    } finally { if (process != IntPtr.Zero) CloseHandle(process); }
  }

  public static void Run(string command) {
    // libuv gives the supervisor a fourth CRT descriptor for its private result pipe.
    using (var result = new FileStream(new SafeFileHandle(GetDescriptorHandle(3), false), FileAccess.Write)) {
      var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
      Check(job != IntPtr.Zero);
      uint exitCode;
      try {
        var limits = new ExtendedLimits { Basic = new BasicLimits { Flags = KillOnJobClose } };
        Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))));
        exitCode = Drain(job, Launch(job, command));
      } finally { Check(CloseHandle(job)); }
      var report = BitConverter.GetBytes(exitCode);
      result.Write(report, 0, report.Length);
    }
  }
}
'@
[PetAgentShellJob]::Run('${commandEntry.replaceAll("'", "''")}')
exit 0
} catch {
  exit 1
}
`;

const encodedSupervisor = Buffer.from(supervisor, 'utf16le').toString('base64');

export function startWindowsJob(
  executable: string,
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const child = spawn(
    executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedSupervisor],
    {
      cwd,
      env: { ...env, [commandVariable]: command },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    },
  );
  const report = child.stdio[3] as Readable;
  const result = new Promise<number | undefined>((resolve) => {
    const bytes = Buffer.alloc(4);
    let length = 0;
    report.on('data', (chunk: Buffer) => {
      chunk.copy(bytes, length);
      length += chunk.length;
    });
    report.once('end', () => resolve(length === bytes.length ? bytes.readUInt32LE() : undefined));
    report.once('error', () => resolve(undefined));
    report.once('close', () => resolve(undefined));
  });
  return { child, report, result };
}
