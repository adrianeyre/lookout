# Changelog

## [1.16.2](https://github.com/adrianeyre/lookout/compare/v1.16.1...v1.16.2) (2026-12-29)

### Bug Fixes

* Temporary files matches Docker disc's height and can be made shorter ([8879387](https://github.com/adrianeyre/lookout/commit/88793871b4318a8b51e238e7de88e5b23b8b23e1))

## [1.16.1](https://github.com/adrianeyre/lookout/compare/v1.16.0...v1.16.1) (2026-12-29)

### Bug Fixes

* Temporary files can be the same height as Docker disc ([d29034c](https://github.com/adrianeyre/lookout/commit/d29034cf950c49d1a70c9ecf68280eee6ca7c413))

## [1.16.0](https://github.com/adrianeyre/lookout/compare/v1.15.1...v1.16.0) (2026-12-29)

### Features

* purge the Host's old temporary files from the Host page ([05e69fe](https://github.com/adrianeyre/lookout/commit/05e69fe1878c7bbe21a420fd1cd3c900dd15c705))

## [1.15.1](https://github.com/adrianeyre/lookout/compare/v1.15.0...v1.15.1) (2026-12-28)

### Bug Fixes

* space above the helper note on a Host Service's own page ([9c1c37e](https://github.com/adrianeyre/lookout/commit/9c1c37e372385f91246446d199da50a6886ea3c1))

## [1.15.0](https://github.com/adrianeyre/lookout/compare/v1.14.0...v1.15.0) (2026-12-28)

### Features

* a page for each Host Service, and sorting and warnings on the list ([c5eddd7](https://github.com/adrianeyre/lookout/commit/c5eddd706f1193fb8f9dae8047a9c47385ac3498))

## [1.14.0](https://github.com/adrianeyre/lookout/compare/v1.13.0...v1.14.0) (2026-12-27)

### Features

* Services page that lists, stops, starts and restarts Host Services ([4a321d6](https://github.com/adrianeyre/lookout/commit/4a321d6976ca473a896e03b2093c8024dbfa5ae5))

## [1.13.0](https://github.com/adrianeyre/lookout/compare/v1.12.0...v1.13.0) (2026-12-26)

### Features

* red box around unused Containers, Images and volumes on the Docker page ([864eb75](https://github.com/adrianeyre/lookout/commit/864eb750f14714244ac176df224449cd8b07c6d8))

## [1.12.0](https://github.com/adrianeyre/lookout/compare/v1.11.0...v1.12.0) (2026-12-23)

### Features

* email Alerts for problems that last, chosen in Settings ([d200780](https://github.com/adrianeyre/lookout/commit/d2007808c583b9f602d7f88557f651ff3155b389))

## [1.11.0](https://github.com/adrianeyre/lookout/compare/v1.10.0...v1.11.0) (2026-12-23)

### Features

* show each website's latest requests on its Site Stats page ([791445f](https://github.com/adrianeyre/lookout/commit/791445fdac39bd0e1945e86e2052b756a6a8f9bd))

### Bug Fixes

* check a site the Host does not serve at its public address ([225be5f](https://github.com/adrianeyre/lookout/commit/225be5f3cd919c0fbd37b6e3e1cf93044a500984))

## [1.10.0](https://github.com/adrianeyre/lookout/compare/v1.9.0...v1.10.0) (2026-12-18)

### Features

* list software unpacked into folders, such as Blender, on the Software page ([bdc3f10](https://github.com/adrianeyre/lookout/commit/bdc3f106e20aca00d39cb702e0a5da04afd6724b))

## [1.9.0](https://github.com/adrianeyre/lookout/compare/v1.8.0...v1.9.0) (2026-12-18)

### Features

* Software tab, apt update badges, and a Not monitored hint on Websites ([30f17dc](https://github.com/adrianeyre/lookout/commit/30f17dc50c45eadf0d8444cd1eb29ef2723af66e)), closes [#35](https://github.com/adrianeyre/lookout/issues/35) [#36](https://github.com/adrianeyre/lookout/issues/36) [#37](https://github.com/adrianeyre/lookout/issues/37)

## [1.8.0](https://github.com/adrianeyre/lookout/compare/v1.7.0...v1.8.0) (2026-12-03)

### Features

* Delete all unused Images, and hide the In use heading ([9e5176b](https://github.com/adrianeyre/lookout/commit/9e5176b550e002ff10dee2574c4a38140cf539d0))

## [1.7.0](https://github.com/adrianeyre/lookout/compare/v1.6.1...v1.7.0) (2026-12-03)

### Features

* delete unused Images from the Docker page ([3f3a426](https://github.com/adrianeyre/lookout/commit/3f3a426ae5c08b7ec88df547420d633916377b3f))

## [1.6.1](https://github.com/adrianeyre/lookout/compare/v1.6.0...v1.6.1) (2026-12-03)

### Bug Fixes

* **web:** show Image IDs at the size of the rest of their row ([2626a6e](https://github.com/adrianeyre/lookout/commit/2626a6e073a8c31fe5c53e7d6c0d174a38955832))

## [1.6.0](https://github.com/adrianeyre/lookout/compare/v1.5.2...v1.6.0) (2026-12-03)

### Features

* **docker:** list every Image on the Docker page ([dfc6a2c](https://github.com/adrianeyre/lookout/commit/dfc6a2cbc4bd932b4a90a02831f03d5094dbc0f6))

## [1.5.2](https://github.com/adrianeyre/lookout/compare/v1.5.1...v1.5.2) (2026-12-02)

### Bug Fixes

* **image:** label each platform's Image with its release version, not "main" ([c5abea8](https://github.com/adrianeyre/lookout/commit/c5abea8fa9ec29781a54fefc1b15642cadca3ef6)), references [#21](https://github.com/adrianeyre/lookout/issues/21)
* **web:** keep dimmed text readable when a chart part is highlighted ([c67dc79](https://github.com/adrianeyre/lookout/commit/c67dc79c688fca7090a59aea77134f016c98f8e7))

## [1.5.1](https://github.com/adrianeyre/lookout/compare/v1.5.0...v1.5.1) (2026-12-02)

### Bug Fixes

* **image:** build the arm64 Image again by not installing the devEngines Node runtime ([4556608](https://github.com/adrianeyre/lookout/commit/4556608f175185220054db0e36c652f45288e04a))

## [1.5.0](https://github.com/adrianeyre/lookout/compare/v1.4.0...v1.5.0) (2026-11-30)

### Features

* **web:** linked chart highlighting, and green, amber and red for every status ([3faadf5](https://github.com/adrianeyre/lookout/commit/3faadf52b6d6730a0efc4b6f22205dd0a33468f7))

## [1.4.0](https://github.com/adrianeyre/lookout/compare/v1.3.0...v1.4.0) (2026-11-30)

### Features

* **host:** Disc folders and Memory pages, Largest folders as a pie ([5e308a3](https://github.com/adrianeyre/lookout/commit/5e308a3384bc1f35314a0a1f2feff0b2b221ab23))
* **web:** say Disc everywhere it is shown, refresh screenshots with the new pages ([e52f96b](https://github.com/adrianeyre/lookout/commit/e52f96b6c1812140824004f7cc32076b4a0529bf))

### Bug Fixes

* **host:** 24px folder link targets, and resize test on a Widget drawn at its own height ([6452d8b](https://github.com/adrianeyre/lookout/commit/6452d8b5e885e53477d469b7c57da5661d58d3ed))

## [1.3.0](https://github.com/adrianeyre/lookout/compare/v1.2.0...v1.3.0) (2026-11-26)

### Features

* **docker:** volumes under each Container, and delete unused ones ([e8673a9](https://github.com/adrianeyre/lookout/commit/e8673a9fdcaebb71c2b6ec8402ac0d651aa30847))

## [1.2.0](https://github.com/adrianeyre/lookout/compare/v1.1.0...v1.2.0) (2026-11-26)

### Features

* **stats:** site stats store, access-log visitors, uptime history and sizes ([035ec11](https://github.com/adrianeyre/lookout/commit/035ec11134bfb5880d74565225164da50df8a6c8)), closes [#6](https://github.com/adrianeyre/lookout/issues/6) [#7](https://github.com/adrianeyre/lookout/issues/7) [#8](https://github.com/adrianeyre/lookout/issues/8) [#9](https://github.com/adrianeyre/lookout/issues/9)
* **web:** Site Stats page, visitors on Websites and a Docker disk card ([19cb794](https://github.com/adrianeyre/lookout/commit/19cb794419ab844b291ab8b1b650a34cd889b3cf)), closes [#10](https://github.com/adrianeyre/lookout/issues/10) [#11](https://github.com/adrianeyre/lookout/issues/11)

## [1.1.0](https://github.com/adrianeyre/lookout/compare/v1.0.0...v1.1.0) (2026-11-26)

### Features

* **settings:** change the password from Settings ([c852064](https://github.com/adrianeyre/lookout/commit/c8520647ebbcf18683912ad9cd6a28e044186898))
* **sites:** judge short-lived certificates by their lifetime ([c55d5ff](https://github.com/adrianeyre/lookout/commit/c55d5ffa9c842126420c65de0af26c2eb559e316))
* **web:** collapsible Compose Projects, busiest interfaces first, back button ([64eb5b4](https://github.com/adrianeyre/lookout/commit/64eb5b46f59c1485edc4d7a120ceb929d72d37de))

### Bug Fixes

* **ci:** backdate the e2e certificate and leave CHANGELOG.md to semantic-release ([3784576](https://github.com/adrianeyre/lookout/commit/37845765308e72ab96da487a123c1c66c2ad4a2e))

## 1.0.0 (2026-11-26)

### Features

* initial import of Lookout ([68f7fc4](https://github.com/adrianeyre/lookout/commit/68f7fc45c02b3a97454311512594a411e160f780))

### Bug Fixes

* **ci:** let the release gate run with no pen-test round open ([08c9bed](https://github.com/adrianeyre/lookout/commit/08c9beddd9a8e8c38c446b2a4d9a981d2b5d3d69)), references [#75](https://github.com/adrianeyre/lookout/issues/75)
* **ci:** write the release version without npm ([467d1c2](https://github.com/adrianeyre/lookout/commit/467d1c2288c0aa7ca5b706680328f3eda051ba73))
