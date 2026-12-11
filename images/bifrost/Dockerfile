# Not built. Dependabot tracks the Bifrost image here (it does not read Helm values); the chart's
# bifrost.image (charts/kaiju/values.yaml and templates/_models.tpl defaults) must pin the same tag
# and digest — charts/kaiju/tests/models.test.ts fails otherwise. When Dependabot bumps this line,
# update those two in the same PR and check the release notes and license (docs/licensing.md).
FROM docker.io/maximhq/bifrost:v2.8.0@sha256:0aabbad1f76822d03071470fc1fdd05957392f5568080b74410f5a852123afc5
