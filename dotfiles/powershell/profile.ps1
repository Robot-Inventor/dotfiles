[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding("utf-8")
$ENV:LESSCHARSET = "utf-8"

# Import the Chocolatey Profile that contains the necessary code to enable
# tab-completions to function for `choco`.
# Be aware that if you are missing these lines from your profile, tab completion
# for `choco` will not function.
# See https://ch0.co/tab-completion for details.
$ChocolateyProfile = "$env:ChocolateyInstall\helpers\chocolateyProfile.psm1"
if (Test-Path($ChocolateyProfile)) {
  Import-Module "$ChocolateyProfile"
}

Remove-Item Alias:ni -Force -ErrorAction Ignore
Invoke-Expression (&starship init powershell)

(&mise activate pwsh) | Out-String | Invoke-Expression

function gcd {
    $repo = ghq list --full-path | fzf --no-multi --height=40% --layout=reverse --border
    if ($repo) {
        Set-Location -LiteralPath $repo
    }
}
