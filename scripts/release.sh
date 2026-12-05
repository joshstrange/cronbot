#!/usr/bin/env bash
# Cuts a cronbot release: an annotated tag vX.Y.Z on a release/vX.Y branch, pushed to GitHub. Pushing the tag starts
# the Publish workflow (.github/workflows/publish.yml), which checks the tag, runs CI on it, publishes the package to
# npm and makes a GitHub Release. Needs git. gh (logged in) is optional: with it, the script prints the run's address.
#
#   release.sh create [-m <msg> | --auto-message] [--yes] [--dry-run]
#       From main: fast-forwards origin/main into the current release/vX.Y branch, tags the next patch, and pushes
#       both. Refused if the release branch has commits main doesn't (use the next form instead).
#       From a release/vX.Y branch (already pushed): tags that branch as it stands. Pushes only the tag.
#   release.sh create:minor | create:major [-m <msg> | --auto-message] [--yes] [--dry-run]
#       From main: starts release/vX.(Y+1) or release/v(X+1).0 at origin/main, tags .0, and pushes both.
#
#   -m <msg>    The tag's message: one line saying what's new. It becomes the GitHub Release's notes. Asked for if not
#               given; required with --yes (unless --auto-message).
#   --auto-message
#               Build the message from the pull requests merged into origin/main since the previous release tag: their
#               titles, joined with "; ", cut to about 300 characters with "; and N more". Not with -m.
#   --yes       Don't ask. For agents and scripts. Without it, the script asks, and only on a terminal.
#   --dry-run   Check everything and say what it would do, without tagging or pushing.
#
# After a successful push (not on --dry-run) the last line printed is "release: vX.Y.Z", the tag pushed, for automation.
#
# The first release (no vX.Y.Z tag on origin yet) is create:minor, which makes v0.1.0 on release/v0.1. A bare create
# has no release line to patch yet, so it is refused and says so. create:major makes v1.0.0.
# See docs/releasing.md.
set -euo pipefail

WORKFLOW=publish.yml
TAG_RE='^v([0-9]+)\.([0-9]+)\.([0-9]+)$'

say() { printf '%s\n' "$*"; }
die() {
	printf 'release.sh: %s\n' "$1" >&2
	shift
	local line
	for line in "$@"; do printf '  %s\n' "$line" >&2; done
	exit 1
}
usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

# Arguments -----------------------------------------------------------------------------------------------------------
CMD=${1:-}
[[ -n "$CMD" ]] || {
	usage
	exit 1
}
shift
MESSAGE="" YES=false DRY=false AUTO=false MSG_TIP="" MSG_PREV=""
MESSAGE_MAX=300
while (($#)); do
	case "$1" in
	-m | --message)
		[[ $# -ge 2 ]] || die "-m needs a message"
		MESSAGE=$2
		shift 2
		;;
	--auto-message)
		AUTO=true
		shift
		;;
	-y | --yes)
		YES=true
		shift
		;;
	--dry-run)
		DRY=true
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	*) die "unknown argument: $1" "Run scripts/release.sh --help for the forms it takes." ;;
	esac
done

case "$CMD" in
create | create:minor | create:major)
	if $AUTO && [[ -n "$MESSAGE" ]]; then
		die "-m and --auto-message together: pick one." "-m is your own message; --auto-message builds it from the merged pull requests."
	fi
	if $YES && ! $DRY && ! $AUTO && [[ -z "$MESSAGE" ]]; then
		die "--yes needs a tag message: -m \"<what's new, one line>\" (or --auto-message)"
	fi
	[[ "$MESSAGE" != *$'\n'* ]] || die "the tag message is one line; it heads the GitHub Release"
	;;
-h | --help | help)
	usage
	exit 0
	;;
*) die "unknown command: $CMD" "Run scripts/release.sh --help for the forms it takes." ;;
esac

command -v git >/dev/null || die "git isn't installed"
git rev-parse --git-dir >/dev/null 2>&1 || die "run this inside the cronbot repo"

# Helpers -------------------------------------------------------------------------------------------------------------
sha_of() { git rev-parse -q --verify "$1^{commit}" 2>/dev/null || true; }
short() { git rev-parse --short "$1"; }
is_ancestor() { git merge-base --is-ancestor "$1" "$2"; }
current_branch() { git symbolic-ref -q --short HEAD || true; }
headline() { git log -1 --format='%h %s' "$1"; }

# owner/repo on GitHub, from origin's URL. RELEASE_REPO overrides it (the tests use that). Empty if origin isn't GitHub.
repo_slug() {
	if [[ -n "${RELEASE_REPO:-}" ]]; then
		printf '%s' "$RELEASE_REPO"
		return 0
	fi
	local url
	url=$(git remote get-url origin 2>/dev/null || true)
	if [[ "$url" =~ github\.com[:/]([^/]+/[^/]+)$ ]]; then
		printf '%s' "${BASH_REMATCH[1]%.git}"
	fi
}

# Origin's release tags, read once by fetch. The next version comes from these, never from local tags: a stray local
# tag (v7.0.0, say) would otherwise start a release line nobody meant.
REMOTE_TAGS=""
load_remote_tags() {
	local out
	out=$(git ls-remote --tags --refs origin 'refs/tags/v*' 2>&1) || die "couldn't list origin's tags:" "$out"
	REMOTE_TAGS=$(printf '%s\n' "$out" | awk '{ sub("^refs/tags/", "", $2); print $2 }')
}
# Origin's release tags, lowest to highest by version (not by date or by name).
release_tags() {
	printf '%s\n' "$REMOTE_TAGS" | grep -E "$TAG_RE" | sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | sed 's/^/v/' || true
}

# confirm "<question>": yes with --yes; asks on a terminal, where only y or yes goes ahead; refuses otherwise, since a
# piped answer is too easy to get wrong.
confirm() {
	$YES && return 0
	[[ -t 0 ]] || die "nothing to ask on: this isn't a terminal." "Pass --yes to go ahead without asking (and -m)."
	local answer
	read -r -p "$1 [y/N] " answer
	[[ "$answer" == y || "$answer" == Y || "$answer" == yes ]] || {
		say "Stopped; nothing changed."
		exit 0
	}
}

# pr_titles <tip> [<since>]: the title of each pull request merged along tip's first-parent history after <since>,
# oldest first, one per line. A squash or rebase merge's subject is the title, less a trailing " (#N)". A merge commit
# ("Merge pull request #N from ...") carries it as the first line of its body. Any other commit counts by its subject.
pr_titles() {
	local tip=$1 since=${2:-} range rec rest subj body title
	range=$tip
	[[ -z "$since" ]] || range="$since..$tip"
	while IFS= read -r -d '' rec; do
		rest=${rec#*$'\x1f'}
		subj=${rest%%$'\x1f'*}
		body=${rest#*$'\x1f'}
		title=$subj
		if [[ "$subj" =~ ^Merge\ pull\ request\ \#[0-9]+\ from\  ]]; then
			title=$(printf '%s\n' "$body" | sed -n '/[^[:space:]]/{p;q;}')
			[[ -n "$title" ]] || title=$subj
		fi
		title=$(printf '%s' "$title" | tr '\t\r' '  ' | sed -E 's/ +\(#[0-9]+\)[[:space:]]*$//; s/^[[:space:]]+//; s/[[:space:]]+$//')
		[[ -z "$title" ]] || printf '%s\n' "$title"
	done < <(git log -z --first-parent --reverse --format='%P%x1f%s%x1f%b' "$range")
}

# auto_message <tip> [<since>]: the titles joined with "; ". Past MESSAGE_MAX characters it keeps the first ones that
# fit and ends "; and N more", so it still reads as a GitHub Release heading.
auto_message() {
	local titles=() t line joined="" count i msg suffix
	while IFS= read -r line; do titles+=("$line"); done < <(pr_titles "$@")
	count=${#titles[@]}
	((count > 0)) || return 1
	for t in "${titles[@]}"; do joined+="${joined:+; }$t"; done
	if ((${#joined} <= MESSAGE_MAX)); then
		printf '%s' "$joined"
		return 0
	fi
	msg=""
	for ((i = 0; i < count; i++)); do
		t=${titles[i]}
		suffix="; and $((count - i)) more"
		if ((i == 0)); then
			# Always keep the first title, cut if it alone is too long.
			if ((${#t} + ${#suffix} > MESSAGE_MAX)); then t="${t:0:$((MESSAGE_MAX - ${#suffix} - 1))}…"; fi
			msg=$t
			continue
		fi
		if ((${#msg} + 2 + ${#t} + ${#suffix} > MESSAGE_MAX)); then break; fi
		msg+="; $t"
	done
	((i < count)) || {
		printf '%s' "$msg"
		return 0
	}
	printf '%s; and %d more' "$msg" "$((count - i))"
}

tag_message() {
	if $AUTO; then
		local prev_name=${MSG_PREV#refs/tags/}
		MESSAGE=$(auto_message "$MSG_TIP" "$MSG_PREV") ||
			die "no pull request has merged since ${prev_name:-the start of history}, so there is no message to build." \
				"Say what's new yourself with -m."
		say "  message: $MESSAGE"
		return 0
	fi
	[[ -n "$MESSAGE" ]] && return 0
	if $DRY; then
		MESSAGE="(the tag message)"
		return 0
	fi
	[[ -t 0 ]] || die "a new tag needs a message: -m \"<what's new, one line>\""
	while [[ -z "$MESSAGE" ]]; do read -r -p "What's new in this release (one line, heads the GitHub Release): " MESSAGE; done
}

# run <cmd...>: runs it, or with --dry-run says it would.
run() {
	if $DRY; then say "  [dry-run] $*"; else "$@"; fi
}

fetch() {
	local err
	err=$(git fetch -q origin --tags 2>&1) || die "git fetch origin --tags failed:" "$err" \
		"If a tag was \"rejected (would clobber existing tag)\", your local copy differs from origin's." \
		"Delete it (git tag -d <tag>) and run this again, or find out why it differs."
	load_remote_tags
}

clean_tree() {
	git update-index -q --refresh || true
	git diff-index --quiet HEAD -- || die "you have uncommitted changes; commit or stash them first."
}

tag_free() {
	local sha
	if printf '%s\n' "$REMOTE_TAGS" | grep -qxF "$1"; then
		die "tag $1 is already on origin. Someone may have released since; run this again."
	fi
	sha=$(sha_of "refs/tags/$1")
	[[ -z "$sha" ]] || die "you have a local tag $1 ($(short "$sha")) that isn't on origin. Delete it (git tag -d $1) and run this again."
}

# published <tag>: what happens once the tag is on GitHub. The push itself started the Publish workflow; this only
# finds its run, to print the address.
published() {
	local tag=$1 repo url="" i
	repo=$(repo_slug)
	if [[ -z "$repo" ]]; then
		say "Pushing $tag started the Publish workflow on GitHub."
		return 0
	fi
	if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
		for i in 1 2 3 4 5 6 7 8 9 10; do
			url=$(gh run list -R "$repo" --workflow "$WORKFLOW" --branch "$tag" --event push --limit 1 \
				--json url --jq '.[0].url // empty' 2>/dev/null || true)
			[[ -n "$url" ]] && break
			[[ $i == 10 ]] || sleep "${RELEASE_POLL_SECONDS:-3}"
		done
	fi
	if [[ -n "$url" ]]; then
		say "Publishing $tag: $url"
		say "Watch it with: gh run watch -R $repo ${url##*/}"
	else
		say "Pushing $tag started the Publish workflow: https://github.com/$repo/actions/workflows/$WORKFLOW"
		say "Watch it with: gh run watch -R $repo   (then pick the run for $tag)"
	fi
	say "It checks the tag, runs CI on its commit, publishes cronbot ${tag#v} to npm and makes the GitHub Release."
}

# create from main: fold origin/main into the release branch (or start a new one), tag it, push both ----------------
create_from_main() {
	local bump=$1 branch_now origin_main local_main highest next major minor patch branch local_br origin_br base
	branch_now=$(current_branch)
	[[ "$branch_now" == main ]] || die "$CMD releases main, so run it from main (you're on ${branch_now:-a detached HEAD})." \
		"To tag a release branch as it stands instead: git checkout release/vX.Y && scripts/release.sh create"
	origin_main=$(sha_of refs/remotes/origin/main)
	[[ -n "$origin_main" ]] || die "origin/main not found. Is origin this repo on GitHub?"
	local_main=$(sha_of refs/heads/main)
	if [[ "$local_main" != "$origin_main" ]]; then
		if is_ancestor "$local_main" "$origin_main"; then
			say "Your main is behind origin/main; that's fine, origin/main is what's released."
		else
			die "your main has commits that aren't on origin/main. Only what's on origin/main is released." \
				"Get them there through a pull request first, or reset main to origin/main."
		fi
	fi

	highest=$(release_tags | tail -n 1)
	if [[ -z "$highest" ]]; then
		# No release yet: the line starts below v0.1.0, so there's nothing for a patch to follow.
		case "$bump" in
		patch)
			die "there's no release yet, so there's no release line to patch." \
				"The first release is v0.1.0 on release/v0.1: scripts/release.sh create:minor -m \"<what's new>\""
			;;
		minor) next=v0.1.0 ;;
		major) next=v1.0.0 ;;
		esac
		say "No release tag on origin yet, so this is the first release: $next."
	else
		[[ "$highest" =~ $TAG_RE ]]
		major=$((10#${BASH_REMATCH[1]})) minor=$((10#${BASH_REMATCH[2]})) patch=$((10#${BASH_REMATCH[3]}))
		case "$bump" in
		patch) next=v$major.$minor.$((patch + 1)) ;;
		minor) next=v$major.$((minor + 1)).0 ;;
		major) next=v$((major + 1)).0.0 ;;
		esac
		say "Highest release so far: $highest"
	fi
	[[ "$next" =~ $TAG_RE ]]
	branch=release/v${BASH_REMATCH[1]}.${BASH_REMATCH[2]}
	tag_free "$next"

	local_br=$(sha_of "refs/heads/$branch")
	origin_br=$(sha_of "refs/remotes/origin/$branch")
	if [[ -n "$local_br" || -n "$origin_br" ]]; then
		[[ "$bump" == patch ]] || die "$branch already exists, so $next can't start it." \
			"For the next patch on it: scripts/release.sh create"
		base=${origin_br:-$local_br}
		is_ancestor "$base" "$origin_main" || die "$branch has commits that aren't on main (cherry-picks?), so main can't be fast-forwarded into it." \
			"To release that branch as it stands: git checkout $branch && git push origin $branch && scripts/release.sh create"
		if [[ -n "$local_br" && -n "$origin_br" ]] && ! is_ancestor "$local_br" "$origin_br"; then
			die "your $branch has commits that aren't on origin/$branch, and this would leave them behind." \
				"Push them (git push origin $branch) or drop them, then run this again."
		fi
		if [[ -n "$highest" && "$(sha_of "refs/tags/$highest")" == "$origin_main" ]]; then
			die "nothing new on main since $highest."
		fi
	fi

	say ""
	say "Release $next on $branch, at origin/main:"
	say "  $(headline "$origin_main")"
	if [[ -n "$highest" ]]; then
		say "  $(git rev-list --count "refs/tags/$highest..$origin_main") commit(s) since $highest"
	fi
	MSG_TIP=$origin_main MSG_PREV=${highest:+refs/tags/$highest}
	tag_message
	$DRY || confirm "Tag $next, push it and $branch, and publish it to npm?"

	run git tag -a "$next" -m "$MESSAGE" "$origin_main"
	# One push for both, all or nothing. Without --force GitHub refuses it unless the branch fast-forwards.
	if ! run git push -q --atomic origin "$origin_main:refs/heads/$branch" "refs/tags/$next"; then
		git tag -d "$next" >/dev/null
		die "the push was refused, so nothing was released (the local tag $next is deleted again)." \
			"If someone released meanwhile, run this again."
	fi
	# Keep a local copy of the branch in step; harmless if it can't be (checked out in another worktree, say).
	$DRY || git branch -f "$branch" "$origin_main" >/dev/null 2>&1 || true
	$DRY && return 0
	say "Pushed $branch and $next."
	published "$next"
	say "release: $next"
}

# create from a release branch: tag it as it stands, push the tag ---------------------------------------------------
create_as_is() {
	local branch major minor local_br origin_br origin_main on next
	branch=$(current_branch)
	[[ "$branch" =~ ^release/v([0-9]+)\.([0-9]+)$ ]] ||
		die "create runs from main (to release main) or from a release/vX.Y branch (to release it as it stands)." \
			"You're on ${branch:-a detached HEAD}."
	major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]}
	local_br=$(sha_of "refs/heads/$branch")
	origin_br=$(sha_of "refs/remotes/origin/$branch")
	[[ -n "$origin_br" ]] || die "$branch isn't on origin yet. Push it first: git push origin $branch"
	if [[ "$local_br" != "$origin_br" ]]; then
		if is_ancestor "$origin_br" "$local_br"; then
			die "$branch has commits that aren't on origin. Push them first: git push origin $branch"
		fi
		die "$branch differs from origin/$branch. Make them match (git pull --ff-only) and run this again."
	fi

	# The Publish workflow refuses a tag whose commit isn't on main, so refuse here, before a tag is pushed for nothing.
	origin_main=$(sha_of refs/remotes/origin/main)
	[[ -n "$origin_main" ]] || die "origin/main not found. Is origin this repo on GitHub?"
	is_ancestor "$local_br" "$origin_main" ||
		die "$branch has commits that aren't on origin/main, and the Publish workflow only accepts a tag whose commit is on main." \
			"Merge them to main through a pull request first, then run this again."

	on=$(release_tags | grep -E "^v$major\.$minor\." | tail -n 1 || true)
	if [[ -n "$on" ]]; then
		[[ "$on" =~ $TAG_RE ]]
		next=v$major.$minor.$((10#${BASH_REMATCH[3]} + 1))
		[[ "$(sha_of "refs/tags/$on")" != "$local_br" ]] || die "nothing new on $branch since $on."
		say "Highest release on $branch: $on"
	else
		next=v$major.$minor.0
	fi
	tag_free "$next"

	say ""
	say "Release $next on $branch as it stands:"
	say "  $(headline "$local_br")"
	MSG_TIP=$local_br MSG_PREV=${on:+refs/tags/$on}
	tag_message
	$DRY || confirm "Tag $branch as $next, push the tag, and publish it to npm?"
	run git tag -a "$next" -m "$MESSAGE" "$local_br"
	if ! run git push -q origin "refs/tags/$next"; then
		git tag -d "$next" >/dev/null
		die "the push was refused, so nothing was released (the local tag $next is deleted again)."
	fi
	$DRY && return 0
	say "Pushed $next."
	published "$next"
	say "release: $next"
}

clean_tree
fetch
case "$CMD" in
create)
	if [[ "$(current_branch)" == main ]]; then create_from_main patch; else create_as_is; fi
	;;
create:minor | create:major) create_from_main "${CMD#create:}" ;;
esac
if $DRY; then
	say ""
	say "Dry run: nothing was tagged or pushed."
fi
exit 0
