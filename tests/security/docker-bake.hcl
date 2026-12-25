# Builds the same two images as run.sh, for GitHub, where the layers come from a cache.
group "default" { targets = ["server", "security"] }
target "server" {
  context    = "."
  dockerfile = "apps/server/Dockerfile"
  tags       = ["newharness-server"]
}
target "security" {
  context    = "."
  dockerfile = "tests/security/Dockerfile"
  contexts   = { newharness-server = "target:server" }
  tags       = ["newharness-security"]
}
