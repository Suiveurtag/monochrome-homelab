# Monochrome Homelab

**This project is getting a new name.** It started as a homelab adaptation, but the changes to the interface, the music library, and the way the app runs have taken it in a different direction. I’m keeping the current name until the new one is ready.

> Even open-source software deserves a good UI.

**Based on [Monochrome](https://github.com/monochrome-music/monochrome).** This is an independently maintained fork, not an official Monochrome release. Credit for the original app goes to the Monochrome team and its contributors.

## A music app for your homelab

Run a music library on your own server and open it in a browser. I want self-hosted software to feel as good to use as it does to tinker with.

- **Your own library.** PocketBase stores accounts, library metadata, and audio files; Docker Compose runs the stack.
- **An import page built for managing music.** Browse uploads by day, album, or artist, and select multiple tracks without leaving the library. See the [import redesign](https://github.com/Suiveurtag/monochrome-homelab/pull/122).
- **Settings you can actually find.** Search across settings, preview themes, and use a layout that adapts to narrow screens. See the [settings redesign](https://github.com/Suiveurtag/monochrome-homelab/pull/123).

## Try it locally

**Early alpha.** Things can break or change between updates. Try it on a test instance and keep a separate copy of your music library.

Start with the [Docker deployment guide](DOCKER.md). It covers the Compose setup, local development, and configuration. See [releases](https://github.com/Suiveurtag/monochrome-homelab/releases) for tagged builds and their status.

## Feedback and contributions

If you try it on your homelab, I’d like to know what worked and where you got stuck. [Open an issue](https://github.com/Suiveurtag/monochrome-homelab/issues/new) with your setup, what you expected, and what happened. For code changes, see the [contribution guide](CONTRIBUTING.md).

## License

[Apache License 2.0](license). See [third-party licenses](licenses/) for component notices.
