# Not built. Dependabot tracks the Bifrost image here (it does not read Helm values); the chart's
# bifrost.image (charts/kaiju/values.yaml and templates/_models.tpl defaults) must pin the same tag
# and digest — charts/kaiju/tests/models.test.ts fails otherwise. When Dependabot bumps this line,
# update those two in the same PR and check the release notes and license (docs/licensing.md).
FROM docker.io/maximhq/bifrost:v2.10.0@sha256:b10c0e416b5f893f12e9349bd6468cb9e98fd9c2ca24fdeaa1799c6c117b47fc
