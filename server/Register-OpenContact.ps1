#requires -Version 7.2
# Review before running. Keep this setup file private until registration finishes.
# Run on the administrator's workstation with an interactive browser.
$ErrorActionPreference = 'Stop'
$settings = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('PARAMETERS_BASE64')) | ConvertFrom-Json
$graph = 'https://graph.microsoft.com/v1.0'
$graphApp = '00000003-0000-0000-c000-000000000000'
$name = "OpenContact $($settings.role)"
if ($settings.direct) { $name = "OpenContact $(([uri]$settings.callback).Host)" }
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($settings.certificate))
if ($settings.tenant) { Write-Host "Tenant   $($settings.tenant)" }
Write-Host "Callback $($settings.callback)"
$sha256 = [Convert]::ToBase64String($cert.GetCertHash([Security.Cryptography.HashAlgorithmName]::SHA256)).TrimEnd('=').Replace('+','-').Replace('/','_')
Write-Host "Certificate SHA-256 (base64url) $sha256"
Write-Host "Registration uses delegated Application.ReadWrite.All in this process only."
Write-Host "The resulting application requests User.Read.All and GroupMember.Read.All."
if (!(Get-Command Connect-MgGraph -ErrorAction SilentlyContinue)) {
  if ((Read-Host 'Install Microsoft.Graph.Authentication from PSGallery for this user? [y/N]') -ne 'y') { return }
  Install-Module Microsoft.Graph.Authentication -Repository PSGallery -Scope CurrentUser -ErrorAction Stop
}

function New-GraphObject($path, $body) {
  Invoke-MgGraphRequest -Method POST -Uri "$graph/$path" -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 12)
}

$login = @{ Scopes='Application.ReadWrite.All'; ContextScope='Process'; NoWelcome=$true }
if ($settings.tenant) { $login.TenantId=$settings.tenant }
Connect-MgGraph @login
try {
  $context = Get-MgContext
  $tenant = [guid]$context.TenantId
  if (!$context.TenantId -or ($settings.tenant -and $tenant -ne $settings.tenant)) { throw 'Unexpected tenant' }
  Write-Host "Signed in as $($context.Account) in tenant $tenant"
  if ((Read-Host 'Review the tenant and callback. Type REGISTER to create OpenContact') -cne 'REGISTER') { return }
  $apps = Invoke-MgGraphRequest -Method GET -Uri "$graph/applications?`$filter=displayName eq '$name'&`$select=id,appId,web,appRoles,keyCredentials,groupMembershipClaims,signInAudience"
  if ($apps.value.Count -gt 1) { throw 'Ambiguous registration. Inspect the matching applications in Entra.' }
  if ($apps.value.Count -eq 1) {
    $app = $apps.value[0]
    $thumbprint = [Convert]::ToBase64String($cert.GetCertHash())
    $matchesMode = if ($settings.direct) { $app.groupMembershipClaims -eq 'DirectoryRole' -and $app.signInAudience -eq 'AzureADMyOrg' } else { $app.appRoles.id -contains $settings.role }
    if (!$matchesMode -or $app.web.redirectUris -notcontains $settings.callback -or $app.keyCredentials.customKeyIdentifier -notcontains $thumbprint) {
      throw 'Existing app does not match this installation. No changes made.'
    }
  } else {
    $service = Invoke-MgGraphRequest -Method GET -Uri "$graph/servicePrincipals(appId='$graphApp')?`$select=appRoles"
    $permissions = foreach ($permission in @('GroupMember.Read.All','User.Read.All')) {
      $match = @($service.appRoles | Where-Object { $_.value -eq $permission -and $_.isEnabled -and $_.allowedMemberTypes -contains 'Application' })
      if ($match.Count -ne 1) { throw "Could not identify $permission" }
      @{ id = $match[0].id; type = 'Role' }
    }
    $spec = @{
      displayName = $name
      signInAudience = 'AzureADMyOrg'
      web = @{ redirectUris = @($settings.callback) }
      keyCredentials = @(@{ type='AsymmetricX509Cert'; usage='Verify'; key=$settings.certificate; displayName='OpenContact server' })
      appRoles = @(@{ id=$settings.role; value='OpenContact.Admin'; displayName='OpenContact administrator'
        allowedMemberTypes=@('User'); description='Administer this OpenContact installation'; isEnabled=$true })
      requiredResourceAccess = @(@{resourceAppId=$graphApp; resourceAccess=@($permissions)})
    }
    if ($settings.direct) {
      $spec.Remove('appRoles')
      $spec.groupMembershipClaims = 'DirectoryRole'
    }
    $app = New-GraphObject 'applications' $spec
  }
  $principals = Invoke-MgGraphRequest -Method GET -Uri "$graph/servicePrincipals?`$filter=appId eq '$($app.appId)'"
  if ($principals.value.Count -gt 1) { throw 'Ambiguous enterprise application.' }
  if ($principals.value.Count -eq 0) {
    $principal = New-GraphObject 'servicePrincipals' @{appId=$app.appId;appRoleAssignmentRequired=(!$settings.direct)}
  } else {
    $principal = $principals.value[0]
  }
  if (!$settings.direct -and !$principal.appRoleAssignmentRequired) { throw 'Require assignment on the enterprise application before continuing.' }
} finally {
  Disconnect-MgGraph | Out-Null
}
Write-Host "Registered $name in $tenant"
Write-Output $app.appId
if ($settings.direct) {
  Write-Host 'Use the tenant and application IDs above to prepare your OpenContact setup link. Approve Graph access in OpenContact.'
} elseif ($settings.binding) {
  $origin = ([uri]$settings.callback).GetLeftPart([UriPartial]::Authority)
  $url = "$origin/#registered=$($settings.binding)&tenant=$tenant&client=$([guid]$app.appId)&principal=$([guid]$principal.id)"
  Write-Host 'Continue in the browser where you started OpenContact setup.'
  Write-Host $url
  Start-Process $url
} else {
  Write-Host 'Grant Graph admin consent, assign the OpenContact administrator role and enter the client ID in Settings.'
}
