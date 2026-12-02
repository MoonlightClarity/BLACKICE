# Native Windows implementation for the existing idle-interruption state model.
# These functions are inert when loaded. Inspect uses only query APIs and read-only registry keys.
# API contracts: learn.microsoft.com/windows/win32/api/powrprof/nf-powrprof-powerreadacvalueindex
# learn.microsoft.com/windows/win32/api/powersetting/nf-powersetting-powerwriteacvalueindex
# learn.microsoft.com/windows/win32/api/winuser/nf-winuser-systemparametersinfow
$script:IdlePowerSettings = [ordered]@{
  sleep = @('238c9fa8-0aad-41ed-83f4-97be242c8f20','29f6c1db-86da-48c5-9fdb-f2b67b1f44da')
  unattended = @('238c9fa8-0aad-41ed-83f4-97be242c8f20','7bc4a2f9-d8fc-4469-b07b-33eb785aaca0')
  hibernate = @('238c9fa8-0aad-41ed-83f4-97be242c8f20','9d7815a6-7ee4-497e-8888-515a05f02364')
  display = @('7516b95f-f776-4464-8c53-06167f40cc99','3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e')
  lid = @('4f971e89-eebd-4455-a8de-9e59040e7347','5ca83367-6e45-459f-a27b-476b1d01c936')
  wake = @('fea3413e-7e05-4911-9a71-700331f1c294','0e796bdb-100d-47d6-a2d5-f7d2daa51f51')
}

function Initialize-IdleNative {
  if ('BlackiceIdleNative' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BlackiceIdleNative {
  [DllImport("powrprof.dll")] static extern uint PowerGetActiveScheme(IntPtr root, out IntPtr scheme);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
  [DllImport("powrprof.dll")] static extern uint PowerReadACValueIndex(IntPtr root, ref Guid scheme, ref Guid group, ref Guid setting, out uint value);
  [DllImport("powrprof.dll")] static extern uint PowerReadDCValueIndex(IntPtr root, ref Guid scheme, ref Guid group, ref Guid setting, out uint value);
  [DllImport("powrprof.dll")] static extern uint PowerWriteACValueIndex(IntPtr root, ref Guid scheme, ref Guid group, ref Guid setting, uint value);
  [DllImport("powrprof.dll")] static extern uint PowerWriteDCValueIndex(IntPtr root, ref Guid scheme, ref Guid group, ref Guid setting, uint value);
  [DllImport("powrprof.dll")] static extern uint PowerSetActiveScheme(IntPtr root, ref Guid scheme);
  [DllImport("powrprof.dll")] [return: MarshalAs(UnmanagedType.U1)] static extern bool GetPwrCapabilities(IntPtr capabilities);
  [DllImport("user32.dll", EntryPoint="SystemParametersInfoW", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetParameter(uint action, uint parameter, out int value, uint flags);
  [DllImport("user32.dll", EntryPoint="SystemParametersInfoW", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool SetParameter(uint action, uint parameter, IntPtr value, uint flags);
  public static string ActiveScheme() {
    IntPtr memory; if (PowerGetActiveScheme(IntPtr.Zero, out memory) != 0 || memory == IntPtr.Zero) return null;
    try { return ((Guid)Marshal.PtrToStructure(memory, typeof(Guid))).ToString(); } finally { LocalFree(memory); }
  }
  public static object Read(string scheme, string group, string setting, bool ac) {
    Guid s, g, k; if (!Guid.TryParse(scheme,out s) || !Guid.TryParse(group,out g) || !Guid.TryParse(setting,out k)) return null;
    uint value; uint code = ac ? PowerReadACValueIndex(IntPtr.Zero,ref s,ref g,ref k,out value) : PowerReadDCValueIndex(IntPtr.Zero,ref s,ref g,ref k,out value);
    return code == 0 ? (object)(long)value : null;
  }
  public static uint Write(string scheme, string group, string setting, bool ac, uint value) {
    Guid s=new Guid(scheme), g=new Guid(group), k=new Guid(setting);
    return ac ? PowerWriteACValueIndex(IntPtr.Zero,ref s,ref g,ref k,value) : PowerWriteDCValueIndex(IntPtr.Zero,ref s,ref g,ref k,value);
  }
  public static uint Activate(string scheme) { Guid s=new Guid(scheme); return PowerSetActiveScheme(IntPtr.Zero,ref s); }
  public static object[] Capabilities() {
    // Query a sufficiently sized native structure; its first nine BOOLEAN fields
    // are fixed by SYSTEM_POWER_CAPABILITIES, including lid (2) and hiberfile (8).
    IntPtr memory=Marshal.AllocHGlobal(256);
    try { if(!GetPwrCapabilities(memory)) return new object[]{null,null}; return new object[]{Marshal.ReadByte(memory,2)!=0,Marshal.ReadByte(memory,8)!=0}; }
    finally { Marshal.FreeHGlobal(memory); }
  }
  public static object ScreenSaver() { int value; return GetParameter(0x10,0,out value,0) ? (object)value : null; }
  public static bool DisableScreenSaver() { return SetParameter(0x11,0,IntPtr.Zero,3); }
}
'@ | Out-Null
}

function Read-IdleRegistry([string]$Hive, [string]$Key, [string]$Name) {
  $base = $null; $opened = $null
  try {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::$Hive,[Microsoft.Win32.RegistryView]::Registry64)
    $opened = $base.OpenSubKey($Key,$false)
    if ($null -eq $opened -or $opened.GetValueNames() -notcontains $Name) { return @{ exists=$false } }
    $kind = $opened.GetValueKind($Name).ToString()
    $value = $opened.GetValue($Name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if ($kind -eq 'DWord') { $value = [long]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$value),0)) }
    return @{ exists=$true; kind=$kind; value=$value }
  } catch { return @{ exists=$null; kind=$null; value=$null } }
  finally { if($null -ne $opened){$opened.Dispose()}; if($null -ne $base){$base.Dispose()} }
}
function Test-IdleNoPolicy($Policy) {
  return ($Policy.exists -eq $false -and $null -ne $Policy.exists) -or ($Policy.exists -eq $true -and $Policy.kind -eq 'DWord' -and $Policy.value -eq 0)
}
function Test-IdleNoScreenPolicy($Policy) {
  if($Policy.exists -eq $false -and $null -ne $Policy.exists){return $true}
  if($Policy.exists -ne $true){return $false}
  if($Policy.kind -eq 'String'){return ($Policy.value -is [string] -and $Policy.value -ceq '0')}
  return ($Policy.kind -eq 'DWord' -and ($Policy.value -is [int] -or $Policy.value -is [long] -or $Policy.value -is [uint32] -or $Policy.value -is [uint64]) -and $Policy.value -eq 0)
}
function ConvertTo-IdlePresenceState($Settings) {
  $unknown=@{ known=$false; lock=$null; dim=$null }
  if($null -eq $Settings){return $unknown}
  try {
    $lock=$Settings.PSObject.Properties['IsLockOnLeaveEnabled']
    $dim=$Settings.PSObject.Properties['IsAdaptiveDimmingEnabled']
    if($null -eq $dim){$dim=$Settings.PSObject.Properties['IsAttentionAwareDimmingEnabled']}
    if($null -eq $lock -or $null -eq $dim -or $lock.Value -isnot [bool] -or $dim.Value -isnot [bool]){return $unknown}
    return @{ known=$true; lock=$lock.Value; dim=$dim.Value }
  } catch { return $unknown }
}
function Read-IdlePresence {
  try {
    $sensor = [Windows.Devices.Sensors.HumanPresenceSensor,Windows.Devices.Sensors,ContentType=WindowsRuntime]::GetDefault()
    if ($null -eq $sensor) { return @{ known=$true; lock=$false; dim=$false } }
    $settings = [Windows.Devices.Sensors.HumanPresenceSettings,Windows.Devices.Sensors,ContentType=WindowsRuntime]::GetCurrentSettings()
    return ConvertTo-IdlePresenceState $settings
  } catch { return @{ known=$false; lock=$null; dim=$null } }
}
function Read-IdlePresencePolicy {
  $unknown=$false
  foreach($name in @('ForceInstantLock','ForceInstantDim','ForceLockTimeout')) {
    foreach($key in @('Software\Policies\Microsoft\HumanPresence','Software\Microsoft\PolicyManager\current\device\HumanPresence')) {
      $value=Read-IdleRegistry 'LocalMachine' $key $name
      if($value.exists -eq $true -and ($value.kind -ne 'DWord' -or $value.value -ne 0)){return $true}
      if($null -eq $value.exists){$unknown=$true}
    }
  }
  if($unknown){return $null}; return $false
}
function Read-IdleInactivitySource($Inactivity,$MdmLock,$MdmInactivity) {
  if (Test-IdleNoPolicy $Inactivity) { return @{ external=$false; reason='inactive' } }
  if ($null -eq $MdmLock.exists -or $null -eq $MdmInactivity.exists) { return @{ external=$null; reason='device-management-unverified' } }
  if (!(Test-IdleNoPolicy $MdmLock) -or !(Test-IdleNoPolicy $MdmInactivity)) { return @{ external=$true; reason='device-management' } }
  if ($Inactivity.exists -ne $true -or $Inactivity.kind -ne 'DWord' -or $null -eq $Inactivity.value) { return @{external=$null;reason='source-unverified'} }
  try {
    # RSOP_RegistryValue exposes Path, Data and Type, not keyName/valueName.
    # Require a current matching DWORD and affirmative source. Stale or malformed
    # resultant policy is unknown, never permission to override a configured limit.
    $values=@(Get-CimInstance -Namespace 'root\rsop\computer' -ClassName RSOP_RegistryValue -OperationTimeoutSec 3 -ErrorAction Stop |
      Where-Object { $_.Path -is [string] -and $_.Path -match '^(MACHINE|HKLM|HKEY_LOCAL_MACHINE)\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System\\InactivityTimeoutSecs$' })
    if($values.Count -eq 0){return @{external=$null;reason='source-unverified'}}
    $sources=@()
    foreach($value in $values){
      if(($value.Type -isnot [uint32] -and $value.Type -isnot [int]) -or $value.Type -ne 4 -or $value.Data -isnot [string]){
        return @{external=$null;reason='source-unverified'}
      }
      [uint32]$parsed=0
      $data=$value.Data.Trim()
      if($data -match '^0[xX]([0-9a-fA-F]{1,8})$'){
        $valid=[uint32]::TryParse($Matches[1],[Globalization.NumberStyles]::HexNumber,[Globalization.CultureInfo]::InvariantCulture,[ref]$parsed)
      }else{
        $valid=[uint32]::TryParse($data,[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$parsed)
      }
      if(!$valid -or [long]$parsed -ne $Inactivity.value -or $value.GPOID -isnot [string] -or [string]::IsNullOrWhiteSpace($value.GPOID)){
        return @{external=$null;reason='source-unverified'}
      }
      $sources+=$value.GPOID.Trim()
    }
    if(@($sources | Where-Object { $_ -notmatch '^(LocalGPO|Local Group Policy)$' }).Count){return @{external=$true;reason='resultant-policy'}}
    return @{external=$false;reason='local-resultant-policy'}
  } catch {}
  return @{ external=$null; reason='source-unverified' }
}
function Read-IdleBootTime {
  try { return (Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 3 -ErrorAction Stop).LastBootUpTime.ToUniversalTime().ToString('o') } catch { return $null }
}
function Read-IdleRestart([string]$StatePath,$Inactivity) {
  if(!$StatePath){return $false}
  $stream=$null;$reader=$null
  try {
    # File.Exists also returns false for unreadable paths. Only a missing file or
    # parent proves no restart marker; access and parse failures remain unknown.
    $stream=[IO.File]::Open($StatePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
    if($stream.Length -gt 65536){return $null}
    $reader=[IO.StreamReader]::new($stream,[Text.Encoding]::UTF8,$true)
    $state=$reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
    if($state.schemaVersion -ne 1 -or $state.inactivityChangedAtBoot -isnot [string] -or [string]::IsNullOrWhiteSpace($state.inactivityChangedAtBoot)){return $null}
    [datetime]$recordedBoot=[datetime]::MinValue
    if(![datetime]::TryParse($state.inactivityChangedAtBoot,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind,[ref]$recordedBoot)){return $null}
    $boot=Read-IdleBootTime
    if(!$boot){return $null}
    if($boot -ne $state.inactivityChangedAtBoot){return $false}
    if($null -eq $Inactivity.exists -or ($Inactivity.exists -eq $true -and $Inactivity.kind -ne 'DWord')){return $null}
    return (Test-IdleNoPolicy $Inactivity)
  } catch [IO.FileNotFoundException] { return $false }
    catch [IO.DirectoryNotFoundException] { return $false }
    catch { return $null }
  finally { if($null -ne $reader){$reader.Dispose()}elseif($null -ne $stream){$stream.Dispose()} }
}
function Read-IdleState([string]$StatePath) {
  Initialize-IdleNative
  $scheme=[BlackiceIdleNative]::ActiveScheme()
  $power=[ordered]@{}
  foreach($name in $script:IdlePowerSettings.Keys){
    $ids=$script:IdlePowerSettings[$name]; $policy='Software\Policies\Microsoft\Power\PowerSettings\'+$ids[1]
    $power[$name]=@{
      ac=[BlackiceIdleNative]::Read($scheme,$ids[0],$ids[1],$true)
      dc=[BlackiceIdleNative]::Read($scheme,$ids[0],$ids[1],$false)
      acPolicy=(Read-IdleRegistry 'LocalMachine' $policy 'ACSettingIndex')
      dcPolicy=(Read-IdleRegistry 'LocalMachine' $policy 'DCSettingIndex')
    }
  }
  $caps=[BlackiceIdleNative]::Capabilities()
  $screenPolicies=[ordered]@{}
  foreach($hive in @('CurrentUser','LocalMachine')){
    foreach($name in @('ScreenSaveActive','ScreenSaverIsSecure','ScreenSaveTimeOut')){
      $screenPolicies[$hive+$name]=Read-IdleRegistry $hive 'Software\Policies\Microsoft\Windows\Control Panel\Desktop' $name
    }
  }
  $inactivity=Read-IdleRegistry 'LocalMachine' 'Software\Microsoft\Windows\CurrentVersion\Policies\System' 'InactivityTimeoutSecs'
  $mdmLock=Read-IdleRegistry 'LocalMachine' 'Software\Microsoft\PolicyManager\current\device\DeviceLock' 'MaxInactivityTimeDeviceLock'
  $mdmInactivity=Read-IdleRegistry 'LocalMachine' 'Software\Microsoft\PolicyManager\current\device\LocalPoliciesSecurityOptions' 'InteractiveLogon_MachineInactivityLimit'
  return [ordered]@{
    schemaVersion=1; powerScheme=$scheme; power=$power; lidPresent=$caps[0]; hibernationEnabled=$caps[1]
    screenSaver=@{active=[BlackiceIdleNative]::ScreenSaver();policies=$screenPolicies}
    dynamicLock=(Read-IdleRegistry 'CurrentUser' 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon' 'EnableGoodbye')
    inactivity=$inactivity; inactivitySource=(Read-IdleInactivitySource $inactivity $mdmLock $mdmInactivity)
    mdmLock=$mdmLock; mdmInactivity=$mdmInactivity
    presence=(Read-IdlePresence); presencePolicy=(Read-IdlePresencePolicy)
    restartRequired=(Read-IdleRestart $StatePath $inactivity)
  }
}
function Write-IdleRegistry([string]$Hive,[string]$Key,[string]$Name,[int]$Value){
  $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::$Hive,[Microsoft.Win32.RegistryView]::Registry64)
  $opened=$null
  try{$opened=$base.CreateSubKey($Key,$true);$opened.SetValue($Name,$Value,[Microsoft.Win32.RegistryValueKind]::DWord)}
  finally{if($null -ne $opened){$opened.Dispose()};$base.Dispose()}
}
function Save-IdleJson([string]$Path,$Value){
  $parent=[IO.Path]::GetDirectoryName($Path);[IO.Directory]::CreateDirectory($parent)|Out-Null
  $temporary=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
  [IO.File]::WriteAllText($temporary,($Value|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
  try { Move-Item -LiteralPath $temporary -Destination $Path -Force -ErrorAction Stop } finally { if([IO.File]::Exists($temporary)){[IO.File]::Delete($temporary)} }
}
function Save-IdleBackup([string]$BackupRoot,$Before){
  $directory=Join-Path $BackupRoot (([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'))+'-'+[Guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($directory)|Out-Null
  Save-IdleJson (Join-Path $directory 'before.json') $Before
  return $directory
}
function Set-IdlePowerValue([string]$Scheme,[string]$Name,[string]$Mode){
  $ids=$script:IdlePowerSettings[$Name]
  if([BlackiceIdleNative]::Write($Scheme,$ids[0],$ids[1],($Mode -eq 'ac'),0) -ne 0){throw 'Power setting was not written.'}
}
function Set-IdleHibernation {
  $powercfg=Join-Path $env:SystemRoot 'System32\powercfg.exe'
  & $powercfg /hibernate off 2>$null | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Hibernation was not changed.'}
}
function Set-IdlePresence {
  $settings=[Windows.Devices.Sensors.HumanPresenceSettings,Windows.Devices.Sensors,ContentType=WindowsRuntime]::GetCurrentSettings()
  $settings.IsLockOnLeaveEnabled=$false
  if($null -ne $settings.PSObject.Properties['IsAdaptiveDimmingEnabled']){$settings.IsAdaptiveDimmingEnabled=$false}else{$settings.IsAttentionAwareDimmingEnabled=$false}
  [Windows.Devices.Sensors.HumanPresenceSettings,Windows.Devices.Sensors,ContentType=WindowsRuntime]::UpdateSettings($settings)
}
function Invoke-IdleEnable([string]$BackupRoot,[string]$StatePath){
  $before=Read-IdleState $StatePath
  $backup=Save-IdleBackup $BackupRoot $before
  $result=@{schemaVersion=1;backupPath=$backup;failed=$false;planChanged=$false;sourceUnknown=$false;externalManaged=$false}
  try {
  # Each operation rereads policy and the active plan. A policy change or another
  # application switching plans is not silently overwritten.
  $powerChanged=$false
  foreach($name in $script:IdlePowerSettings.Keys){
    if($name -eq 'lid' -and $before.lidPresent -ne $true){continue}
    foreach($mode in @('ac','dc')){
      $old=$before.power[$name][$mode]
      if($null -eq $old -or $old -eq 0 -or !(Test-IdleNoPolicy $before.power[$name][$mode+'Policy'])){continue}
      $current=Read-IdleState $StatePath
      if(!$before.powerScheme -or $current.powerScheme -ne $before.powerScheme){$result.failed=$true;$result.planChanged=$true;break}
      if($current.power[$name][$mode] -ne $old -or !(Test-IdleNoPolicy $current.power[$name][$mode+'Policy'])){$result.failed=$true;continue}
      try{Set-IdlePowerValue $before.powerScheme $name $mode;$powerChanged=$true}catch{$result.failed=$true}
    }
    if($result.planChanged){break}
  }
  if($powerChanged){
    try{if([BlackiceIdleNative]::ActiveScheme() -ne $before.powerScheme){$result.planChanged=$true;throw 'Plan changed.'};if([BlackiceIdleNative]::Activate($before.powerScheme) -ne 0){throw 'Plan activation failed.'}}catch{$result.failed=$true}
  }
  if($result.planChanged){return $result}
  $current=Read-IdleState $StatePath
  if($current.hibernationEnabled -eq $true -and (Test-IdleNoPolicy $current.power.hibernate.acPolicy) -and (Test-IdleNoPolicy $current.power.hibernate.dcPolicy)){
    try{Set-IdleHibernation}catch{$result.failed=$true}
  }
  $current=Read-IdleState $StatePath
  $policies=@($current.screenSaver.policies.Values)
  if($current.screenSaver.active -eq 1 -and $policies.Count -eq 6 -and @($policies|Where-Object{!(Test-IdleNoScreenPolicy $_)}).Count -eq 0){
    try{if(![BlackiceIdleNative]::DisableScreenSaver()){throw 'Screen saver was not changed.'}}catch{$result.failed=$true}
  }
  $current=Read-IdleState $StatePath
  if($current.dynamicLock.exists -eq $true -and $current.dynamicLock.kind -eq 'DWord' -and $current.dynamicLock.value -eq 1){
    try{Write-IdleRegistry 'CurrentUser' 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon' 'EnableGoodbye' 0}catch{$result.failed=$true}
  }
  $current=Read-IdleState $StatePath
  if($current.presence.known -eq $true -and $current.presencePolicy -eq $false -and $null -ne $current.presencePolicy -and ($current.presence.lock -or $current.presence.dim)){
    try{Set-IdlePresence}catch{$result.failed=$true}
  }
  $current=Read-IdleState $StatePath
  if($current.inactivity.exists -eq $true -and $current.inactivity.kind -eq 'DWord' -and $current.inactivity.value -gt 0){
    if($current.inactivitySource.external -eq $true){$result.externalManaged=$true}
    elseif($null -eq $current.inactivitySource.external){$result.sourceUnknown=$true;$result.failed=$true}
    else{
      try{
        $boot=Read-IdleBootTime
        if(!$StatePath -or !$boot){throw 'Restart state could not be saved.'}
        Save-IdleJson $StatePath @{schemaVersion=1;inactivityChangedAtBoot=$boot}
        Write-IdleRegistry 'LocalMachine' 'Software\Microsoft\Windows\CurrentVersion\Policies\System' 'InactivityTimeoutSecs' 0
      }catch{$result.failed=$true}
    }
  }
  } catch { $result.failed=$true }
  finally {
    # Once the pre-change backup exists, retain its path even if later reads or
    # the final diagnostic write fail, so recovery evidence stays reachable.
    try { Save-IdleJson (Join-Path $backup 'after.json') (Read-IdleState $StatePath) } catch { $result.failed=$true }
  }
  return $result
}
