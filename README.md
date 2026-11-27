# companion-module-better-artnet

An Art-Net output module for Bitfocus Companion with an animation engine: play multi-step fades, chases and loops from a single action.

Based on [companion-module-generic-artnet](https://github.com/bitfocus/companion-module-generic-artnet) by Bitfocus. See HELP.md and LICENSE.

## Releasing

Publish a GitHub release with a version tag, eg `v3.1.0`:

```sh
gh release create v3.1.0 --generate-notes
```

(or create it from the Releases page, with a new tag). Nothing needs to be committed first: the version comes from the tag.

Publishing the release runs `.github/workflows/release.yaml`, which writes the tag's version (`3.1.0`) into `package.json` in its own checkout, builds, lints and tests the module, and attaches `better-artnet-3.1.0.tgz` to the release. Import that file in Companion under Modules.

- Tags must look like `v1.2.3` or `v1.2.3-beta.1`; anything else fails the workflow.
- Marking the release as a pre-release builds the package as a pre-release.
- `package.json` in git stays at `0.0.0`, so local builds (`yarn package`) show up as version 0.0.0.
