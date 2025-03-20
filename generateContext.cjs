const fs = require('fs');
const path = require('path');

const ROOT_DIR = __dirname;
const TARGET_FILE = path.join(ROOT_DIR, 'context.txt');
const DIRS_TO_SCAN = ['src', 'server', 'electron', 'scripts'];
const IGNORED_DIRS = ['node_modules', 'dist', 'build', '.git'];

let output = '';

function scanDir(dir) {
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir);
    for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            if (!IGNORED_DIRS.includes(file)) {
                scanDir(fullPath);
            }
        } else if (stat.isFile()) {
            const ext = path.extname(file).toLowerCase();
            if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.html'].includes(ext)) {
                const content = fs.readFileSync(fullPath, 'utf8');
                const relPath = path.relative(ROOT_DIR, fullPath);
                output += `\n=================================================================\n`;
                output += `File: ${relPath}\n`;
                output += `=================================================================\n\n`;
                output += content + '\n';
            }
        }
    }
}

for (const dir of DIRS_TO_SCAN) {
    scanDir(path.join(ROOT_DIR, dir));
}

// Include specific root files
const rootFiles = ['package.json', 'tsconfig.json', 'tailwind.config.js', 'vite.config.ts'];
for (const file of rootFiles) {
    const fullPath = path.join(ROOT_DIR, file);
    if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        output += `\n=================================================================\n`;
        output += `File: ${file}\n`;
        output += `=================================================================\n\n`;
        output += content + '\n';
    }
}

fs.writeFileSync(TARGET_FILE, output, 'utf8');
console.log(`Context successfully written to ${TARGET_FILE}`);
