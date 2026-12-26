// Node + @resvg/resvg-js 2.6.2. Run only when updating the bundled icons.
// Ship native-size PNGs: Debian minimal may not install the SVG pixbuf loader.
const fs = require('node:fs')
const path = require('node:path')
const {Resvg} = require('@resvg/resvg-js')
const originals = JSON.parse(fs.readFileSync(path.join(__dirname, 'lucide-icons.json'), 'utf8'))
const colors = {blue:'#002FA7', ink:'#344664', slate:'#425778', white:'#ffffff',
                teal:'#087e7c', violet:'#6847b5', muted:'#65768f'}
const render = {
  ink: {18:'arrow-left arrow-right rotate-cw circle-stop house download menu plus star', 15:'x'},
  muted: {16:'search globe', 14:'keyboard', 13:'chevron-down', 19:'search'},
  blue: {15:'globe', 21:'bookmark network', 30:'globe', 16:'star', 23:'globe compass network route'},
  slate: {21:'sliders-horizontal keyboard'},
  white: {20:'arrow-right'}, teal: {21:'download'}, violet: {21:'history search'}
}
const result = {}
for (const [color, sizes] of Object.entries(render)) {
  for (const [size, names] of Object.entries(sizes)) {
    for (const name of names.split(' ')) {
      const input = originals[name].replaceAll('currentColor', colors[color])
      const img = new Resvg(input, {fitTo:{mode:'width', value:Number(size)},
          font:{loadSystemFonts:false}}).render()
      result[[name, size, color].join('/')] = img.asPng().toString('base64')
    }
  }
}
fs.writeFileSync(path.join(__dirname, 'chrome-icons.json'),JSON.stringify(result,null,2)+'\n')
