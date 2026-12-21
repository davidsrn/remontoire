set -e
git init -q -b main
git config user.email test@example.com
git config user.name Test
mkdir src
echo 'module.exports = 1;' > src/app.js
echo 'worktrees/' > .gitignore
echo '{ "version": 1, "git": { "protected": ["main"] }, "hooks": { "disabled": ["broadcast-inbox"] } }' > .remontoire.json
git add -A
git commit -q -m init
echo 'module.exports = 2;' > src/app.js
git add src/app.js
