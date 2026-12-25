fish_add_path --path "$HOME/.local/bin" "$HOME/bin"

set -gx EDITOR vi
set -gx VISUAL vi

if status is-interactive
    "$HOME/.local/bin/mise" activate fish | source

    # Address unnatural OpenCode colors in Otty.
    set -gx COLORTERM truecolor

    starship init fish | source
end

function gcd
    set -l repo (ghq list --full-path | fzf --no-multi --height=40% --layout=reverse --border)
    if test -n "$repo"
        cd -- "$repo"
    end
end
