# Not built. Dependabot tracks the Bifrost image here (it does not read Helm values); the chart's
# bifrost.image (charts/kaiju/values.yaml and templates/_models.tpl defaults) must pin the same tag
# and digest — charts/kaiju/tests/models.test.ts fails otherwise. When Dependabot bumps this line,
# update those two in the same PR and check the release notes and license (docs/licensing.md).
FROM docker.io/maximhq/bifrost:v2.9.1@sha256:f258ac001ad64e708be5b477f1648683cc1edc6dbe693aa48195a0526caa7fac
