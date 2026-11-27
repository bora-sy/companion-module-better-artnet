# companion-module-better-artnet

An Art-Net output module for Bitfocus Companion with an animation engine: play multi-step fades, chases and loops from a single action.

Based on [companion-module-generic-artnet](https://github.com/bitfocus/companion-module-generic-artnet) by Bitfocus. See HELP.md and LICENSE.

## Releasing

1. Set the new version in `package.json` (eg `3.1.0`) and commit it.
2. Tag that commit with the same version and a `v` prefix, and push it: `git tag v3.1.0 && git push origin v3.1.0`
3. Publish a GitHub release from the tag: `gh release create v3.1.0 --generate-notes` (or from the Releases page).

Publishing the release runs `.github/workflows/release.yaml`, which checks that the tag matches the `package.json` version, builds the module and attaches `better-artnet-3.1.0.tgz` to the release. Import that file in Companion under Modules.
