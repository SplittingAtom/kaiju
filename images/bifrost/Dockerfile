# Not built. Dependabot tracks the Bifrost image here (it does not read Helm values); the chart's
# bifrost.image (charts/kaiju/values.yaml and templates/_models.tpl defaults) must pin the same tag
# and digest — charts/kaiju/tests/models.test.ts fails otherwise. When Dependabot bumps this line,
# update those two in the same PR and check the release notes and license (docs/licensing.md).
FROM docker.io/maximhq/bifrost:v2.7.0@sha256:5d36913face05d0c55119846fd4bba12f1f7f973b8db40a9df8ff606aad01bfc
