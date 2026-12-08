# Security policy

AdBrake makes no network requests of its own except the weekly download of three public
filter lists, the signed rules data file (`docs/HOTFIX.md`) and, on Twitch only, requests to Twitch's servers (see the privacy policy in
`docs/store/privacy-policy.md`). It collects no data.

## Verify a release
Builds are reproducible. To check that a store zip, a `.crx` or an installed copy is exactly the
source of a release, check out its tag and run `python3 -I tools/verify_build.py PATH`
(see `docs/REPRODUCIBLE.md`). A DIFFERENT result is a security problem: please report it.

## Reporting a vulnerability
Please report privately, not in a public issue: use GitHub's "Report a vulnerability" button
on the repository's Security tab (private advisory). Include the version, steps to reproduce
and the impact. You will get a reply within a few days; this is a one-person hobby project, so
there is no bounty.

## Supported versions
Only the latest release.
