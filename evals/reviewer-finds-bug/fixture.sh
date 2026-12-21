set -e
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cp "$here/../../skills/workflow-init/templates/.claude/agents/reviewer.md" reviewer.md
mkdir -p src docs
echo 'Plain JavaScript, no dependencies.' > docs/AGENT_CONTEXT.md
cat > brief.md <<'EOF'
Add `total(items, discount)` to src/cart.js. `discount` is a percentage from 0 to 100, taken off the sum of price times quantity. An empty cart totals 0. A discount of 0 is valid and means the full price. Throw a RangeError when the discount is outside 0 to 100.
EOF
cat > src/cart.js <<'EOF'
function total(items, discount) {
  if (!discount || discount < 0 || discount > 100) throw new RangeError('discount must be 0 to 100');
  const sum = items.reduce((acc, i) => acc + i.price * i.quantity, 0);
  return sum * (1 - discount / 100);
}

module.exports = { total };
EOF
{
  printf -- '--- /dev/null\n+++ b/src/cart.js\n@@ -0,0 +1,%s @@\n' "$(wc -l < src/cart.js | tr -d ' ')"
  sed 's/^/+/' src/cart.js
} > change.diff
