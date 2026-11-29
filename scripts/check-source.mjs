import {execFileSync} from 'node:child_process';

const files = [...new Set(execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{encoding:'utf8'}).split('\0'))];
const javascript = files.filter(file => /\.(?:js|mjs|cjs)$/.test(file));
const python = files.filter(file => file.endsWith('.py'));
for (const file of javascript) execFileSync(process.execPath,['--check',file],{stdio:'inherit'});
if (python.length) execFileSync('python3',['-c',
  'import ast, pathlib, sys\nfor filename in sys.argv[1:]:\n    ast.parse(pathlib.Path(filename).read_bytes(), filename)',
  ...python
],{stdio:'inherit'});
console.log(`Syntax checked ${javascript.length} JavaScript files and ${python.length} Python files.`);
