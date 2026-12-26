// Run from frontend/ after npm ci. Bundle only the fixed example, without the app or any secrets.
const fs = require('node:fs');
const { build } = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

async function main() {
  const files = ['src/lab/Demo.tsx', 'src/lab/locale.tsx'];
  const content = files.map(file => ({ raw: fs.readFileSync(file, 'utf8'), extension: 'tsx' }));
  const { css } = await postcss([tailwind({content, darkMode:'class'})])
    .process('@tailwind base;@tailwind components;@tailwind utilities;', {from:undefined});
  const bundle = await build({
    stdin:{contents:"import {createRoot} from 'react-dom/client'; import {Demo} from './src/lab/Demo';createRoot(document.getElementById('root')).render(<Demo/>);",resolveDir: process.cwd(),loader:'tsx'},
    bundle:true,write:false,platform:'browser',jsx:'automatic',minify:true,
    define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'offline',setup(b) {
      b.onResolve({filter:/^react-router-dom$/},()=>({path:'link',namespace:'offline'}));
      b.onLoad({filter:/.*/,namespace:'offline'},()=>({resolveDir:process.cwd(),loader:'jsx',
        contents:"export function Link({children,className}){return <a className={className} href='https://github.com/HarleenDance/argus-ai'>{children}</a>}"}));
    }}]
  });
  const script = bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
  const html = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Argus AI · Demo</title><style>'+css+'</style><div id="root"></div><script>'+script+'</script></html>';
  fs.mkdirSync('dist',{recursive:true});
  fs.writeFileSync('dist/Argus-AI-Demo.html',html);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
