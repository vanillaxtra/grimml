#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")" || exit 1

modules=(recorder detector)
errors=0
warnings=0

error() {
    echo "error: $*"
    errors=$((errors + 1))
}

warning() {
    echo "warning: $*"
    warnings=$((warnings + 1))
}

build_log="$(mktemp)"
trap 'rm -f "$build_log"' EXIT

echo "==> Building"
if ! mvn -B clean package -Dmaven.compiler.showWarnings=true -Dmaven.compiler.showDeprecation=true >"$build_log" 2>&1; then
    error "maven build failed: $(grep -m1 -E '\[ERROR\]' "$build_log" || echo 'see maven output')"
fi
while IFS= read -r line; do
    warning "javac: $line"
done < <(grep -E '^\[WARNING\] .*\.java:\[[0-9]+' "$build_log")

parent_version="$(sed -n '0,/<version>/s/.*<version>\(.*\)<\/version>.*/\1/p' pom.xml)"

for module in "${modules[@]}"; do
    echo "==> Checking $module"
    module_version="$(sed -n '0,/<version>/s/.*<version>\(.*\)<\/version>.*/\1/p' "$module/pom.xml")"
    if [[ "$module_version" != "$parent_version" ]]; then
        error "$module/pom.xml version '$module_version' does not match parent version '$parent_version'"
    fi
    jar="$(find "$module/target" -maxdepth 1 -name "*-${module_version}.jar" ! -name 'original-*' 2>/dev/null | head -n1)"
    if [[ -z "$jar" ]]; then
        error "$module jar for version $module_version was not built"
    else
        jar_version="$(unzip -p "$jar" plugin.yml 2>/dev/null | sed -n 's/^version: *\(.*\)$/\1/p' | tr -d "'\"")"
        if [[ "$jar_version" != "$module_version" ]]; then
            error "$module plugin.yml version '$jar_version' does not match pom version '$module_version'"
        fi
    fi
    while IFS= read -r line; do
        warning "unfinished: $line"
    done < <(grep -rnE '\b(TODO|FIXME|XXX)\b' "$module/src/main/java")
done

echo "==> $errors error(s), $warnings warning(s)"
[[ $errors -eq 0 && $warnings -eq 0 ]]
