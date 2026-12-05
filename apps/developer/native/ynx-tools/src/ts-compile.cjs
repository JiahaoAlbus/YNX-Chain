'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
// This process consumes the packaged upstream compiler. No project JavaScript
// configuration or package lifecycle hook is evaluated to perform compilation.
function compile(ts, root, file, output, writerOptions = {}) {
  const inside = (candidate, parent) => {
    const relative = path.relative(parent, candidate);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  };
  const requestedOutput = fs.lstatSync(output, { bigint: true });
  if (!requestedOutput.isDirectory() || requestedOutput.isSymbolicLink()) throw Error('Compiler output directory is a link or unavailable.');
  if (writerOptions.expectedIdentity && (requestedOutput.dev !== writerOptions.expectedIdentity.dev || requestedOutput.ino !== writerOptions.expectedIdentity.ino)) throw Error('Compiler output directory changed before the original task began.');
  const requestedSource = writerOptions.expectedSourceIdentity && fs.lstatSync(file, { bigint: true });
  if (requestedSource && (!requestedSource.isFile() || requestedSource.isSymbolicLink() || requestedSource.dev !== writerOptions.expectedSourceIdentity.dev || requestedSource.ino !== writerOptions.expectedSourceIdentity.ino)) throw Error('Compiler source changed before the original task began.');
  if (requestedSource && ['size','mtimeNs','ctimeNs'].some(key => writerOptions.expectedSourceIdentity[key] !== undefined) && !['size','mtimeNs','ctimeNs'].every(key => typeof writerOptions.expectedSourceIdentity[key] === 'bigint')) throw Error('Original compiler source identity is unavailable.');
  if (requestedSource && ['size','mtimeNs','ctimeNs'].some(key => writerOptions.expectedSourceIdentity[key] !== undefined && requestedSource[key] !== writerOptions.expectedSourceIdentity[key])) throw Error('Compiler source changed before the original task began.');
  root = fs.realpathSync(root); file = fs.realpathSync(file); output = fs.realpathSync(output);
  if (!inside(file, root) || !inside(output, root) || output === root) throw Error('TypeScript input or output escaped the project.');
  const expectedInputs = writerOptions.expectedProjectInputs || [];
  function verifyExpectedInputs() {
    for (const input of expectedInputs) {
      let resolved, current;
      try { resolved = fs.realpathSync(input.path); current = fs.lstatSync(input.realFile, { bigint: true }); }
      catch (cause) { throw Error('Compiler project input changed before or during compilation.', { cause }); }
      if (!inside(input.realFile,root) || resolved !== input.realFile || !current.isFile() || current.isSymbolicLink() || ['dev','ino','mode','size','mtimeNs','ctimeNs'].some(key => current[key] !== input.identity[key])) throw Error('Compiler project input changed before or during compilation.');
    }
  }
  verifyExpectedInputs();
  if (requestedSource) { const source = fs.lstatSync(file, { bigint: true }); if (!source.isFile() || source.isSymbolicLink() || source.dev !== requestedSource.dev || source.ino !== requestedSource.ino) throw Error('Compiler source changed before the original task began.'); }
  const originalOutput = fs.lstatSync(output, { bigint: true });
  if (!originalOutput.isDirectory() || originalOutput.isSymbolicLink() || originalOutput.dev !== requestedOutput.dev || originalOutput.ino !== requestedOutput.ino) throw Error('Compiler output directory changed.');
  let outputFd, outputIdentity, sourceFd;
  if (writerOptions.helper) {
    const expected = fs.lstatSync(output, { bigint: true });
    if (!expected.isDirectory() || expected.isSymbolicLink() || expected.dev !== originalOutput.dev || expected.ino !== originalOutput.ino) throw Error('Compiler output directory changed.');
    outputFd = fs.openSync(output, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
      outputIdentity = fs.fstatSync(outputFd, { bigint: true });
      if (outputIdentity.dev !== expected.dev || outputIdentity.ino !== expected.ino) throw Error('Compiler output directory changed.');
    } catch (error) { fs.closeSync(outputFd); throw error; }
  }
  try {
  let sourceText, sourceVersion;
  const projectInputs = new Map(),projectBinaryInputs = new Map();
  const sameSource = (a, b) => a.isFile() && !a.isSymbolicLink() && ['dev','ino','mode','size','mtimeNs','ctimeNs'].every(key => a[key] === b[key]);
  function readSnapshot(fd, version, label) {
    const length = Number(version.size), max = require('node:buffer').constants.MAX_LENGTH;
    if (!Number.isSafeInteger(length) || length < 0 || length >= max) throw Error(`${label} is too large to read safely.`);
    const buffer = Buffer.allocUnsafe(length + 1); let used = 0;
    while (used < buffer.length) { const count = fs.readSync(fd, buffer, used, buffer.length - used, used); if (!count) break; used += count; }
    if (used !== length || !sameSource(fs.fstatSync(fd, { bigint: true }), version)) throw Error(`${label} changed while reading.`);
    const bytes = buffer.subarray(0, length);
    if (length >= 2 && (bytes[0] === 254 && bytes[1] === 255 || bytes[0] === 255 && bytes[1] === 254) && length % 2) throw Error(`${label} has a truncated UTF-16 encoding.`);
    if (length >= 2 && bytes[0] === 254 && bytes[1] === 255) return Buffer.from(bytes.subarray(0, length & ~1)).swap16().toString('utf16le', 2);
    if (length >= 2 && bytes[0] === 255 && bytes[1] === 254) return bytes.toString('utf16le', 2);
    if (length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return bytes.toString('utf8', 3);
    return bytes.toString('utf8');
  }
  if (requestedSource) {
    sourceFd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    sourceVersion = fs.fstatSync(sourceFd, { bigint: true });
    if (!sameSource(sourceVersion, requestedSource)) throw Error('Compiler source changed before reading.');
    sourceText = readSnapshot(sourceFd, sourceVersion, 'Compiler source');
  }
  function verifySource() {
    verifyExpectedInputs();
    if (!sourceVersion) return;
    let current; try { current = fs.lstatSync(file, { bigint: true }); } catch { throw Error('Compiler source changed during compilation.'); }
    if (!sameSource(fs.fstatSync(sourceFd, { bigint: true }), sourceVersion) || !sameSource(current, sourceVersion) || fs.realpathSync(file) !== file) throw Error('Compiler source changed during compilation.');
    for (const [logical, input] of projectInputs) {
      let stat, resolved; try { resolved = fs.realpathSync(logical); stat = fs.lstatSync(input.path, { bigint: true }); } catch { throw Error('Compiler project input changed during compilation.'); }
      if (resolved !== input.path || !sameSource(stat, input.version)) throw Error('Compiler project input changed during compilation.');
    }
    for (const [logical, input] of projectBinaryInputs) {
      let stat,resolved;try { resolved=fs.realpathSync(logical);stat=fs.lstatSync(input.path,{bigint:true}); } catch { throw Error('Compiler project input changed during compilation.'); }
      if(resolved!==input.path || !sameSource(stat,input.version))throw Error('Compiler project input changed during compilation.');
    }
  }
  const compilerRoot = fs.realpathSync(path.dirname(ts.getDefaultLibFilePath({})));
  function permitted(candidate) {
    try { const logical=path.resolve(candidate),real = fs.realpathSync(logical); return inside(real, root) || !inside(logical,root) && inside(real, compilerRoot); }
    catch { return false; }
  }
  function readProjectInput(name) {
    const logical = path.resolve(name); let resolved;
    try { resolved = fs.realpathSync(logical); } catch { return undefined; }
    if (sourceVersion && resolved === file) {
      if (logical !== file) projectInputs.set(logical, { path: file, version: sourceVersion, text: sourceText });
      return sourceText;
    }
    if (!inside(resolved, root) && (inside(logical,root) || !inside(resolved, compilerRoot))) return undefined;
    if (!sourceVersion || inside(resolved, compilerRoot)) return ts.sys.readFile(name);
    const binary=projectBinaryInputs.get(logical);
    if(binary && (resolved!==binary.path || !sameSource(fs.lstatSync(resolved,{bigint:true}),binary.version)))throw Error('Compiler project input changed during compilation.');
    if (projectInputs.has(logical)) {
      const prior = projectInputs.get(logical);
      if (resolved !== prior.path || !sameSource(fs.lstatSync(resolved, { bigint: true }), prior.version)) throw Error('Compiler project input changed during compilation.');
      return prior.text;
    }
    let fd;
    try {
      const before = fs.lstatSync(resolved, { bigint: true });
      if (!before.isFile() || before.isSymbolicLink()) throw Error('Compiler project input changed before reading.');
      fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const version = fs.fstatSync(fd, { bigint: true });
      if (!sameSource(version, before)) throw Error('Compiler project input changed before reading.');
      const text = readSnapshot(fd, version, 'Compiler project input');
      if (fs.realpathSync(logical) !== resolved || !sameSource(fs.lstatSync(resolved, { bigint: true }), version)) throw Error('Compiler project input changed while reading.');
      projectInputs.set(logical, { path: resolved, version, text }); return text;
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  function readProjectBytes(name) {
    const logical=path.resolve(name),resolved=fs.realpathSync(logical);
    if(!inside(logical,root) || !inside(resolved,root))throw Error('Original runtime resource is outside the project.');
    const before=fs.lstatSync(resolved,{bigint:true});if(!before.isFile() || before.isSymbolicLink())throw Error('Original runtime resource changed before reading.');
    const fd=fs.openSync(resolved,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const version=fs.fstatSync(fd,{bigint:true}),prior=projectInputs.get(logical)||projectBinaryInputs.get(logical);
      if(!sameSource(version,before) || prior && (prior.path!==resolved || !sameSource(prior.version,version)))throw Error('Original runtime resource changed before reading.');
      const length=Number(version.size),max=require('node:buffer').constants.MAX_LENGTH;
      if(!Number.isSafeInteger(length) || length<0 || length>=max)throw Error('Original runtime resource is too large to read safely.');
      const buffer=Buffer.allocUnsafe(length+1);let used=0;while(used<buffer.length){const count=fs.readSync(fd,buffer,used,buffer.length-used,used);if(!count)break;used+=count;}
      if(used!==length || !sameSource(fs.fstatSync(fd,{bigint:true}),version) || fs.realpathSync(logical)!==resolved || !sameSource(fs.lstatSync(resolved,{bigint:true}),version))throw Error('Original runtime resource changed while reading.');
      projectBinaryInputs.set(logical,{path:resolved,version});return buffer.subarray(0,used);
    } finally { fs.closeSync(fd); }
  }
  const host = {
    ...ts.sys,
    readFile: readProjectInput,
    fileExists: name => permitted(name) && ts.sys.fileExists(name),
    directoryExists: name => permitted(name) && ts.sys.directoryExists(name),
    readDirectory: (...args) => permitted(args[0]) ? ts.sys.readDirectory(...args).filter(permitted) : [],
  };
  let options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
  let files = [file]; let errors = [];
  const config = ts.findConfigFile(path.dirname(file), host.fileExists);
  if (config && inside(fs.realpathSync(config), root)) {
    const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, { ...host, onUnRecoverableConfigFileDiagnostic: diagnostic => errors.push(diagnostic) });
    if (!parsed) throw Error('TypeScript project configuration could not be read.');
    if (parsed.projectReferences?.length) throw Error('This project uses TypeScript build references. Run its configured build task before debugging.');
    options = parsed.options; files = parsed.fileNames; errors.push(...parsed.errors);
    if (!files.includes(file)) throw Error('The active file is excluded by its tsconfig. Choose its configured project task.');
    if (options.noEmit || options.emitDeclarationOnly || options.outFile || options.jsx === ts.JsxEmit.Preserve || options.jsx === ts.JsxEmit.ReactNative)
      throw Error('This configuration does not emit directly runnable Node JavaScript. Use the project runtime/build task.');
    if (![ts.ModuleKind.CommonJS, ts.ModuleKind.Node16, ts.ModuleKind.NodeNext].includes(options.module ?? ts.ModuleKind.CommonJS))
      throw Error('This module configuration requires its project runtime. Use the configured project task.');
  }
  const projectResolutionOptions = { ...options };
  // Preserve the configured language/type semantics; only generated debugger
  // artifacts go into this request's new directory, never the user's outDir.
  options = { ...options, rootDir: root, outDir: output, sourceMap: true, inlineSourceMap: false,
    sourceRoot: undefined, mapRoot: undefined, inlineSources: true, noEmitOnError: true, incremental: false, composite: false,
    declaration: false, declarationMap: false, tsBuildInfoFile: undefined };
  const compilerHost = ts.createCompilerHost(options);
  compilerHost.readFile = host.readFile; compilerHost.fileExists = host.fileExists;
  compilerHost.directoryExists = host.directoryExists;
  compilerHost.realpath = name => permitted(name) ? ts.sys.realpath(name) : name;
  if (projectResolutionOptions.rootDir && projectResolutionOptions.outDir) {
    // NodeNext uses the configured root/output relationship to map package
    // import targets back to source. Our isolated emit directory must not
    // change that project-level module resolution.
    compilerHost.resolveModuleNameLiterals = (literals, containingFile, redirected, _options, sourceFile) => literals.map(literal =>
      ts.resolveModuleName(literal.text, containingFile, projectResolutionOptions, compilerHost, undefined, redirected,
        sourceFile ? ts.getModeForUsageLocation(sourceFile, literal) : undefined));
  }
  const runtimeSources = new Set(), outputs = new Map();
  compilerHost.writeFile = (name, text, bom, _error, sources) => {
    name = path.resolve(name);
    if (!inside(name, output)) throw Error('Compiler output escaped its run directory.');
    if (outputs.has(name)) throw Error('Compiler produced a duplicate output path.');
    // TypeScript leaves URL delimiters unescaped in emitted source map names.
    // Node interprets them as fragment/query separators rather than filename.
    if (/\.(?:js|mjs|cjs)$/i.test(name)) text = text.replace(/(\/\/# sourceMappingURL=)([^\r\n]+)(\r?\n?)$/, (_match, prefix, url, ending) => prefix + url.replace(/[#?]/g, value => value === '#' ? '%23' : '%3F') + ending);
    if (/\.(?:js|mjs|cjs)\.map$/i.test(name)) {
      const map = JSON.parse(text);
      if (!Array.isArray(map.sources) || map.sources.some(source => typeof source !== 'string')) throw Error('Compiler source map is invalid.');
      map.sources = map.sources.map(source => encodeURI(source).replace(/[#?]/g, value => value === '#' ? '%23' : '%3F'));
      text = JSON.stringify(map);
    }
    outputs.set(name, bom ? '\uFEFF' + text : text);
    if (/\.(?:js|mjs|cjs)$/i.test(name)) for (const source of sources || []) {
      if (!source.isDeclarationFile) runtimeSources.add(source.fileName);
    }
  };
  const program = ts.createProgram(files, options, compilerHost);
  errors.push(...ts.getPreEmitDiagnostics(program));
  const format = diagnostics => ts.formatDiagnostics(diagnostics, { getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n' });
  if (errors.some(d => d.category === ts.DiagnosticCategory.Error)) throw Error(format(errors));
  const moduleKind = ts.getEmitModuleKind(options);
  const emittedTypeFor = type => moduleKind === ts.ModuleKind.CommonJS ? 'commonjs'
    : [ts.ModuleKind.Node16, ts.ModuleKind.NodeNext].includes(moduleKind) ? type : 'module';
  function remapPackageValue(value,directory) {
    if (typeof value === 'string' && value.startsWith('./') && projectResolutionOptions.rootDir && projectResolutionOptions.outDir) {
      const original = path.resolve(directory,value), outDir=path.resolve(projectResolutionOptions.outDir), sourceDir=path.resolve(projectResolutionOptions.rootDir);
      if (inside(original,outDir)) {
        const sourceTarget=path.resolve(sourceDir,path.relative(outDir,original)),mapped=path.relative(directory,sourceTarget);
        if (inside(sourceTarget,root) && mapped && mapped!=='..' && !mapped.startsWith('..'+path.sep) && !path.isAbsolute(mapped)) return './'+mapped.split(path.sep).join('/');
      }
    }
    if (Array.isArray(value)) return value.map(item=>remapPackageValue(item,directory));
    if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,remapPackageValue(item,directory)]));
    return value;
  }
  function packageResolutionValue(key,value,directory) {
    if (key==='main' && typeof value==='string' && !value.startsWith('./') && !value.startsWith('../') && !path.isAbsolute(value)) {
      const relative='./'+value,mapped=remapPackageValue(relative,directory);return mapped===relative?value:mapped;
    }
    return remapPackageValue(value,directory);
  }
  const packageResolutionKeys=['main','imports','exports'];
  // An imported package.json is both runtime configuration and user data. If
  // its package targets need relocation, give JSON imports an unchanged copy
  // and reserve package.json for the relocated Node package scope.
  const packageDataAliases=new Map(), resolvedJsData=new Map(), resolvedJsonData=new Map(), runtimeJsonInputs=new Map(), extensionlessJsonInputs=new Map(), runtimeReferences=[], importedJsonSources=new Set(program.getSourceFiles().filter(source=>ts.isJsonSourceFile(source)).map(source=>path.resolve(source.fileName)));
  function registerPackageData(name) {
    const original=path.resolve(name);
    if (!inside(original,root) || path.basename(original)!=='package.json' || packageDataAliases.has(original)) return;
    const metadata=JSON.parse(host.readFile(original)),directory=path.dirname(original);
    if (importedJsonSources.has(original) && !packageResolutionKeys.some(key=>Object.hasOwn(metadata,key) && JSON.stringify(metadata[key])!==JSON.stringify(packageResolutionValue(key,metadata[key],directory)))) return;
    const aliasName='.ynx-package-data-'+require('node:crypto').createHash('sha256').update(path.relative(root,original)).digest('hex').slice(0,24)+'.json';
    packageDataAliases.set(original,path.join(directory,aliasName));
  }
  function moduleReference(node) {
    return ts.isStringLiteral(node) && (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent) || ts.isExternalModuleReference(node.parent) ||
      ts.isCallExpression(node.parent) && node.parent.arguments[0]===node && (node.parent.expression.kind===ts.SyntaxKind.ImportKeyword || isNodeRequireCall(node.parent)));
  }
  function isNodeRequireCall(call,checker=program.getTypeChecker()) {
    const expression=call.expression;
    if(ts.isPropertyAccessExpression(expression))return isNodeResolveCall(call,checker);
    return isUnshadowedRequire(expression,checker);
  }
  function isNodeResolveCall(call,checker=program.getTypeChecker()) {
    const expression=call.expression;
    return ts.isPropertyAccessExpression(expression) && !expression.questionDotToken && expression.name.text==='resolve' && call.arguments.length===1 && isUnshadowedRequire(expression.expression,checker);
  }
  function isUnshadowedRequire(expression,checker) {
    if (!ts.isIdentifier(expression) || expression.text!=='require') return false;
    const declarations=checker.getSymbolAtLocation(expression)?.declarations || [];
    // A parameter, local variable or implemented function can shadow Node's
    // loader. Ambient declarations and declarations from .d.ts files do not.
    return !declarations.some(declaration=>!declaration.getSourceFile().isDeclarationFile && !(ts.getCombinedModifierFlags(declaration)&ts.ModifierFlags.Ambient));
  }
  function resolveReference(node,source) {
    const resolved=ts.resolveModuleName(node.text,source.fileName,projectResolutionOptions,compilerHost,undefined,undefined,ts.getModeForUsageLocation(source,node)).resolvedModule?.resolvedFileName;
    if (ts.isCallExpression(node.parent) && isNodeRequireCall(node.parent) && (node.text.startsWith('./') || node.text.startsWith('../')) && !node.text.endsWith('/')) {
      const base=path.resolve(path.dirname(source.fileName),node.text),candidate=base+'.json';
      const emitsResolved=resolved && program.getSourceFiles().some(item=>!item.isDeclarationFile && !ts.isJsonSourceFile(item) && path.resolve(item.fileName)===path.resolve(resolved));
      if(path.basename(candidate)==='package.json' && inside(candidate,root) && !emitsResolved && !host.fileExists(base) && !host.fileExists(base+'.js') && host.fileExists(candidate))return candidate;
    }
    if (resolved) return resolved;
    // Node can require JSON even when the project does not enable TypeScript's
    // resolveJsonModule. Only explicit local JSON paths can use this fallback.
    if ((node.text.startsWith('./') || node.text.startsWith('../')) && node.text.endsWith('.json')) {
      const candidate=path.resolve(path.dirname(source.fileName),node.text);
      if (inside(candidate,root) && host.fileExists(candidate)) return candidate;
    }
  }
  function queueResolvedRuntime(name,from,extra={}) {
    if(!name || !inside(path.resolve(name),root) || !/\.(?:js|cjs|mjs|json)$/i.test(name))return;
    let relative=path.relative(path.dirname(from),name).split(path.sep).join('/');if(!relative.startsWith('./')&&!relative.startsWith('../'))relative='./'+relative;
    runtimeReferences.push({from,name:relative,require:false,...extra});
  }
  function resolveNodeData(name,from) {
    if(!name.startsWith('./') && !name.startsWith('../'))return;
    const base=path.resolve(path.dirname(from),name);
    for(const candidate of [base,base+'.js',base+'.json']) {
      if(!inside(candidate,root))return;
      if(host.fileExists(candidate))return /\.(?:js|cjs|mjs|json)$/i.test(candidate)?candidate:undefined;
    }
  }
  function resolveJsData(name,from) {const file=resolveNodeData(name,from);return file && /\.(?:js|cjs|mjs)$/i.test(file)?file:undefined;}
  function registerJsData(original) {
    if(resolvedJsData.has(original))return;
    resolvedJsData.set(original,readProjectBytes(original));
  }
  function registerJsonData(original, fallbackBase) {
    let entry=resolvedJsonData.get(original);
    if(!entry){entry={bytes:readProjectBytes(original),direct:false,bases:new Set()};resolvedJsonData.set(original,entry);}
    if(fallbackBase)entry.bases.add(fallbackBase);else entry.direct=true;
  }
  for (const source of program.getSourceFiles()) {
    if (ts.isJsonSourceFile(source)) { registerPackageData(source.fileName);continue; }
    if (!inside(path.resolve(source.fileName),root) || source.isDeclarationFile) continue;
    // TypeScript does not necessarily include a JSON source for raw require().
    // Resolve literal references while the original project is still bound.
    const scan = node => {
      const isReference=moduleReference(node),resolveOnly=isReference && ts.isCallExpression(node.parent) && isNodeResolveCall(node.parent);
      const jsData=resolveOnly?resolveJsData(node.text,source.fileName):undefined;if(jsData)registerJsData(jsData);
      const jsonData=resolveOnly?resolveNodeData(node.text,source.fileName):undefined;if(jsonData?.endsWith('.json'))registerJsonData(jsonData,node.text.endsWith('.json')?undefined:jsonData.slice(0,-5));
      if(isReference && !jsData && (node.text.startsWith('./') || node.text.startsWith('../')))runtimeReferences.push({from:source.fileName,name:node.text,require:ts.isCallExpression(node.parent) && isNodeRequireCall(node.parent)});
      if(moduleReference(node) && ts.isCallExpression(node.parent) && isNodeRequireCall(node.parent) &&
          (node.text.startsWith('./') || node.text.startsWith('../')) && !node.text.endsWith('/') && !node.text.endsWith('.json')) {
        const base=path.resolve(path.dirname(source.fileName),node.text),candidate=base+'.json';
        if(inside(candidate,root) && host.fileExists(candidate)) {
          extensionlessJsonInputs.set(candidate,base);
          if(path.basename(candidate)==='package.json' && resolveReference(node,source)===candidate)registerPackageData(candidate);
        }
      }
      if (moduleReference(node) && (node.text.endsWith('.json') || node.text.startsWith('#'))) {
        const resolved=resolveReference(node,source);
        if(resolved){
          if(node.text.startsWith('#'))queueResolvedRuntime(resolved,source.fileName);
          registerPackageData(resolved);
          const original=path.resolve(resolved);
          if(resolveOnly && inside(original,root) && original.endsWith('.json'))registerJsonData(original);
          if(ts.isCallExpression(node.parent) && isNodeRequireCall(node.parent) && inside(original,root) && original.endsWith('.json') && path.basename(original)!=='package.json' && !importedJsonSources.has(original)) {
            const text=host.readFile(original);if(typeof text!=='string')throw Error('Original JSON resource is unavailable.');runtimeJsonInputs.set(original,text);
          }
        }
      }
      ts.forEachChild(node,scan);
    };scan(source);
  }
  const preservePackageData = context => source => {
    const visit = node => {
      if (moduleReference(node)) {
        const jsData=ts.isCallExpression(node.parent) && isNodeResolveCall(node.parent)?resolveJsData(node.text,source.fileName):undefined,resolved=jsData||resolveReference(node,source);
        const alias=!jsData && resolved && packageDataAliases.get(path.resolve(resolved));
        if (alias) { let name=path.relative(path.dirname(source.fileName),alias).split(path.sep).join('/');if (!name.startsWith('./') && !name.startsWith('../')) name='./'+name;return ts.setTextRange(ts.factory.createStringLiteral(name),node); }
      }
      return ts.visitEachChild(node,visit,context);
    };
    return ts.visitNode(source,visit);
  };
  // Emit once into this process's buffer. Scope checks need actual JS outputs,
  // not all compiler inputs; no run files are written before those checks pass.
  const emitted = program.emit(undefined,undefined,undefined,false,packageDataAliases.size?{before:[preservePackageData]}:undefined);
  if (emitted.emitSkipped || emitted.diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) throw Error(format(emitted.diagnostics));
  // Follow literal local JS dependencies without executing them or running
  // package scripts. Already-emitted files retain their compiler output.
  const visitedRuntimeFiles=new Set(),visitedRuntimeDirectories=new Set(),runtimeJsEdits=new Map(),runtimeJsOriginals=new Map();
  for(let index=0;index<runtimeReferences.length;index++) {
    const reference=runtimeReferences[index];if(reference.name.endsWith('/'))continue;
    const base=path.resolve(path.dirname(reference.from),reference.name);
    if(!inside(base,root))continue;
    const candidates=reference.require?[base,base+'.js',base+'.json']:[base];
    let selected=false;
    for(const candidate of candidates) {
      if(!inside(candidate,root))break;
      const target=path.join(output,path.relative(root,candidate));
      if(reference.fromJs && path.basename(candidate)==='package.json' && host.fileExists(candidate)) {
        const text=host.readFile(candidate),metadata=JSON.parse(text),directory=path.dirname(candidate);
        const relocated=packageDataAliases.has(candidate) || packageResolutionKeys.some(key=>Object.hasOwn(metadata,key) && JSON.stringify(metadata[key])!==JSON.stringify(packageResolutionValue(key,metadata[key],directory)));
        if(relocated) {
          if(!reference.span)throw Error('This JavaScript package entry reads relocated metadata without a direct import. Use the configured project runtime/build task.');
          registerPackageData(candidate);const alias=packageDataAliases.get(candidate),aliasTarget=path.join(output,path.relative(root,alias)),copy=outputs.has(target)?outputs.get(target):text;
          if(outputs.has(aliasTarget) && outputs.get(aliasTarget)!==copy)throw Error('Imported package metadata conflicts with compiler output.');
          outputs.set(aliasTarget,copy);
          let name=path.relative(path.dirname(reference.from),alias).split(path.sep).join('/');if(!name.startsWith('./')&&!name.startsWith('../'))name='./'+name;
          const edits=runtimeJsEdits.get(reference.from)||[];edits.push({...reference.span,text:JSON.stringify(name)});runtimeJsEdits.set(reference.from,edits);
          selected=true;break;
        }
      }
      if(outputs.has(target)){selected=true;break;}
      if(!host.fileExists(candidate))continue;
      selected=true;
      if(!/\.(?:js|cjs|mjs|json)$/i.test(candidate))break;
      if(candidate.endsWith('.json') && path.basename(candidate)==='package.json') {
        if(!reference.fromJs)break;
        const text=host.readFile(candidate),metadata=JSON.parse(text),directory=path.dirname(candidate);
        outputs.set(target,text);break;
      }
      if(runtimeJsonInputs.has(candidate))break;
      const text=host.readFile(candidate);if(typeof text!=='string')throw Error('Original runtime resource is unavailable.');
      if(!visitedRuntimeFiles.has(candidate)) {
        visitedRuntimeFiles.add(candidate);outputs.set(target,text);
        if(!candidate.endsWith('.json')) {
          runtimeJsOriginals.set(candidate,text);
          runtimeSources.add(candidate);
          const js=ts.createSourceFile(candidate,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
          // Bind only this JS file, without resolving imports or loading libs,
          // so a local require parameter does not hide unrelated Node calls.
          const bindOptions={allowJs:true,noResolve:true,noLib:true,noEmit:true,target:ts.ScriptTarget.Latest};
          const bindHost={...compilerHost,getSourceFile:name=>path.resolve(name)===candidate?js:undefined};
          const checker=ts.createProgram([candidate],bindOptions,bindHost).getTypeChecker();
          const scanJs=node=>{
            if(ts.isStringLiteral(node) && (node.text.startsWith('./')||node.text.startsWith('../'))) {
              const parent=node.parent,call=ts.isCallExpression(parent)&&parent.arguments[0]===node;
              const ownedRequire=call&&isNodeRequireCall(parent,checker);
              const jsData=call&&isNodeResolveCall(parent,checker)?resolveJsData(node.text,candidate):undefined;
              const jsonData=call&&isNodeResolveCall(parent,checker)?resolveNodeData(node.text,candidate):undefined;if(jsonData?.endsWith('.json'))registerJsonData(jsonData,node.text.endsWith('.json')?undefined:jsonData.slice(0,-5));
              if(jsData)registerJsData(jsData);
              else if(ownedRequire || call&&parent.expression.kind===ts.SyntaxKind.ImportKeyword || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent))runtimeReferences.push({from:candidate,name:node.text,require:ownedRequire,fromJs:true,span:{start:node.getStart(js),end:node.end}});
            }
            if(ts.isStringLiteral(node) && node.text.startsWith('#')) {
              const parent=node.parent,call=ts.isCallExpression(parent)&&parent.arguments[0]===node;
              const ownedRequire=call&&isNodeRequireCall(parent,checker);
              const ownedResolve=call&&isNodeResolveCall(parent,checker);
              if(ownedRequire || ownedResolve || call&&parent.expression.kind===ts.SyntaxKind.ImportKeyword || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
                // JS ASTs bound outside the main program lack an inferred
                // Node format; select the actual call's import/require mode.
                const mode=ownedRequire||ownedResolve?ts.ModuleKind.CommonJS:ts.ModuleKind.ESNext;
                const resolved=ts.resolveModuleName(node.text,candidate,projectResolutionOptions,compilerHost,undefined,undefined,mode).resolvedModule?.resolvedFileName;
                if(ownedResolve && resolved && inside(path.resolve(resolved),root) && resolved.endsWith('.json'))registerJsonData(path.resolve(resolved));
                queueResolvedRuntime(resolved,candidate,{fromJs:true,span:{start:node.getStart(js),end:node.end}});
              }
            }
            ts.forEachChild(node,scanJs);
          };scanJs(js);
        }
      }
      break;
    }
    if(!selected && reference.require && host.directoryExists(base) && !visitedRuntimeDirectories.has(base)) {
      visitedRuntimeDirectories.add(base);
      const manifest=path.join(base,'package.json');
      if(host.fileExists(manifest)) {
        const metadata=JSON.parse(host.readFile(manifest));
        if(typeof metadata.main==='string' && metadata.main && !path.isAbsolute(metadata.main)) {
          const name=metadata.main.startsWith('./')||metadata.main.startsWith('../')?metadata.main:'./'+metadata.main;
          runtimeReferences.push({from:path.join(base,'__ynx_directory_entry__.js'),name,require:true,fromJs:reference.fromJs});
        }
      }
      runtimeReferences.push({from:path.join(base,'__ynx_directory_entry__.js'),name:'./index',require:true,fromJs:reference.fromJs});
    }
  }
  for(const [original,bytes] of resolvedJsData) {
    const target=path.join(output,path.relative(root,original));
    // Node's cache uses the resolved pathname. A distinct copy would make
    // require.cache inconsistent; a rewritten file would change its contents.
    if(runtimeJsEdits.has(original) || outputs.has(target) && !runtimeJsOriginals.has(original) && !Buffer.from(outputs.get(target)).equals(bytes))throw Error('Resolved JavaScript resource needs rewriting. Use the configured project runtime/build task.');
    outputs.set(target,bytes);runtimeJsOriginals.delete(original);
  }
  for(const [source,edits] of runtimeJsEdits) {
    const target=path.join(output,path.relative(root,source));let text=outputs.get(target);
    for(const edit of edits.sort((a,b)=>b.start-a.start))text=text.slice(0,edit.start)+edit.text+text.slice(edit.end);
    outputs.set(target,text);
  }
  for(const [source,original] of runtimeJsOriginals) {
    const target=path.join(output,path.relative(root,source)),text=outputs.get(target),edits=[...(runtimeJsEdits.get(source)||[])].sort((a,b)=>a.start-b.start);
    const generatedStarts=ts.computeLineStarts(text),originalStarts=ts.computeLineStarts(original),positions=new Set(generatedStarts);
    const directives=ts.createScanner(ts.ScriptTarget.Latest,false,ts.LanguageVariant.Standard,original);let directive;
    for(let token=directives.scan();token!==ts.SyntaxKind.EndOfFileToken;token=directives.scan())if(token===ts.SyntaxKind.SingleLineCommentTrivia || token===ts.SyntaxKind.MultiLineCommentTrivia) {
      const match=/^(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=\s*([^\s*]+)/.exec(directives.getTokenText());if(match)directive=match[1];
    }
    if(directive!==undefined) {
      const {pathToFileURL,fileURLToPath}=require('node:url');let url,mapText,base;
      try { url=new URL(directive,pathToFileURL(source)); } catch { continue; }
      if(url.protocol==='data:') {
        const match=/^data:application\/json(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(directive);
        if(!match)continue;
        try { mapText=match[1]?Buffer.from(match[2],'base64').toString('utf8'):decodeURIComponent(match[2]);base=pathToFileURL(source); } catch { continue; }
      } else if(url.protocol==='file:') {
        let mapPath;try { mapPath=fileURLToPath(url); } catch { continue; }
        if((!inside(mapPath,root) || !host.fileExists(mapPath)) && /[#?]/.test(directive)) {
          try { const escaped=new URL(directive.replace(/[#?]/g,character=>character==='#'?'%23':'%3F'),pathToFileURL(source)),file=fileURLToPath(escaped);
            if(inside(file,root) && host.fileExists(file)){url=escaped;mapPath=file;}
          } catch {}
        }
        if(!inside(mapPath,root) || !host.fileExists(mapPath))continue;
        mapText=host.readFile(mapPath);base=url;
      } else continue;
      let map;try { map=JSON.parse(mapText); } catch { continue; }
      const generator=ts.createSourceMapGenerator({getCurrentDirectory:()=>root,getCanonicalFileName:name=>name},path.basename(target),'',root,{});
      const resolveMapReference=(value,parent,directory=false)=>{
        const standard=new URL(value,parent);
        if(!/^[a-z][a-z0-9+.-]*:/i.test(value) && /[#?%]/.test(value)) {
          const escaped=new URL(encodeURI(value).replace(/[#?]/g,character=>character==='#'?'%23':'%3F'),parent);
          const exists=url=>{try{if(url.protocol!=='file:')return false;const file=fileURLToPath(url);return inside(file,root) && (directory?host.directoryExists(file):host.fileExists(file));}catch{return false;}};
          if(!exists(standard) && exists(escaped))return escaped;
        }
        return standard;
      };
      let editIndex=0,delta=0,lastPosition=-1,hasIgnoreList=false,hasLegacyIgnoreList=false;const ignored=new Set(),legacyIgnored=new Set(),sourceContents=new Map();
      function addPosition(position,mapping,indices,names) {
        if(position<lastPosition)return false;lastPosition=position;
        while(editIndex<edits.length && position>=edits[editIndex].end){const edit=edits[editIndex++];delta+=edit.text.length-(edit.end-edit.start);}
        const edit=edits[editIndex],mapped=edit && position>=edit.start?edit.start+delta+Math.min(position-edit.start,edit.text.length):position+delta;
        const generated=ts.computeLineAndCharacterOfPosition(generatedStarts,mapped);
        generator.addMapping(generated.line,generated.character,mapping?.sourceIndex===undefined?undefined:indices[mapping.sourceIndex],mapping?.sourceLine,mapping?.sourceCharacter,mapping?.nameIndex===undefined?undefined:names[mapping.nameIndex]);
        return true;
      }
      function appendMap(current,currentBase,lineOffset,columnOffset,depth,seen) {
        if(depth>32 || current?.version!==3)return false;
        if(current.sections!==undefined) {
          if(!Array.isArray(current.sections) || current.mappings!==undefined || current.sources!==undefined)return false;
          let lastLine=-1,lastColumn=-1;
          for(const section of current.sections) {
            const line=section?.offset?.line,column=section?.offset?.column;
            if(!Number.isSafeInteger(line) || line<0 || !Number.isSafeInteger(column) || column<0 || line<lastLine || line===lastLine && column<=lastColumn || (section?.map===undefined)===(section?.url===undefined))return false;
            const absoluteLine=lineOffset+line,absoluteColumn=line===0?columnOffset+column:column,start=originalStarts[absoluteLine],end=originalStarts[absoluteLine+1]??original.length;
            if(start===undefined || absoluteColumn>end-start || !addPosition(start+absoluteColumn))return false;
            lastLine=line;lastColumn=column;let child=section.map,childBase=currentBase,childSeen=seen;
            if(section.url!==undefined) {
              if(typeof section.url!=='string')return false;
              try{childBase=resolveMapReference(section.url,currentBase);}catch{return false;}
              if(seen.has(childBase.href))return false;
              childSeen=new Set(seen);childSeen.add(childBase.href);let childText;
              if(childBase.protocol==='data:') {
                const data=/^data:application\/json(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(section.url);if(!data)return false;
                try{childText=data[1]?Buffer.from(data[2],'base64').toString('utf8'):decodeURIComponent(data[2]);}catch{return false;}
                childBase=currentBase;
              } else if(childBase.protocol==='file:') {
                let file;try{file=fileURLToPath(childBase);}catch{return false;}
                if(!inside(file,root) || !host.fileExists(file))return false;
                childText=host.readFile(file);
              } else return false;
              try{child=JSON.parse(childText);}catch{return false;}
            }
            if(!appendMap(child,childBase,absoluteLine,absoluteColumn,depth+1,childSeen))return false;
          }
          return true;
        }
        if(!Array.isArray(current.sources) || current.sources.some(value=>typeof value!=='string') || typeof current.mappings!=='string' || current.sourceRoot!==undefined && typeof current.sourceRoot!=='string' ||
            current.names!==undefined && (!Array.isArray(current.names) || current.names.some(value=>typeof value!=='string')) || current.sourcesContent!=null && !Array.isArray(current.sourcesContent))return false;
        for(const key of ['ignoreList','x_google_ignoreList'])if(current[key]!==undefined && (!Array.isArray(current[key]) || current[key].some(index=>!Number.isSafeInteger(index) || index<0 || index>=current.sources.length)))return false;
        let indices;try {
          const parent=current.sourceRoot?resolveMapReference(current.sourceRoot.endsWith('/')?current.sourceRoot:current.sourceRoot+'/',new URL('.',currentBase),true):new URL('.',currentBase);
          indices=current.sources.map((name,index)=>{const id=generator.addSource(resolveMapReference(name,parent).href),content=current.sourcesContent?.[index];
            if(typeof content==='string'){if(sourceContents.has(id) && sourceContents.get(id)!==content)throw Error('Conflicting source map contents.');sourceContents.set(id,content);generator.setSourceContent(id,content);}return id;});
        } catch { return false; }
        if(current.ignoreList!==undefined){hasIgnoreList=true;for(const index of current.ignoreList)ignored.add(indices[index]);}
        if(current.x_google_ignoreList!==undefined){hasLegacyIgnoreList=true;for(const index of current.x_google_ignoreList)legacyIgnored.add(indices[index]);}
        const names=Array.isArray(current.names)?current.names.map(name=>generator.addName(name)):[],decoder=ts.decodeMappings(current.mappings);
        for(let item=decoder.next();!item.done;item=decoder.next()) {
          const mapping=item.value,line=lineOffset+mapping.generatedLine,column=mapping.generatedCharacter+(mapping.generatedLine===0?columnOffset:0),start=originalStarts[line],end=originalStarts[line+1]??original.length;
          if(start===undefined || column>end-start || mapping.sourceIndex!==undefined && indices[mapping.sourceIndex]===undefined || mapping.nameIndex!==undefined && names[mapping.nameIndex]===undefined)return false;
          if(!addPosition(start+column,mapping,indices,names))return false;
        }
        return !decoder.error;
      }
      if(!appendMap(map,base,0,0,0,new Set([base.href])))continue;
      const flattened=generator.toJSON();if(hasIgnoreList)flattened.ignoreList=[...ignored];if(hasLegacyIgnoreList)flattened.x_google_ignoreList=[...legacyIgnored];
      outputs.set(target,text+'\n//# sourceMappingURL=data:application/json;base64,'+Buffer.from(JSON.stringify(flattened)).toString('base64')+'\n');
      continue;
    }
    const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,text);
    while(scanner.scan()!==ts.SyntaxKind.EndOfFileToken)positions.add(scanner.getTokenPos());
    const generator=ts.createSourceMapGenerator({getCurrentDirectory:()=>root,getCanonicalFileName:name=>name},path.basename(target),'',root,{});
    const sourceIndex=generator.addSource(require('node:url').pathToFileURL(source).href);generator.setSourceContent(sourceIndex,original);
    let editIndex=0,delta=0;
    for(const position of [...positions].sort((a,b)=>a-b)) {
      while(editIndex<edits.length && position>=edits[editIndex].start+delta+edits[editIndex].text.length){const edit=edits[editIndex++];delta+=edit.text.length-(edit.end-edit.start);}
      const edit=edits[editIndex],start=edit?edit.start+delta:0,mapped=edit && position>=start?edit.start+Math.min(position-start,edit.end-edit.start):position-delta;
      const generated=ts.computeLineAndCharacterOfPosition(generatedStarts,position),actual=ts.computeLineAndCharacterOfPosition(originalStarts,mapped);
      generator.addMapping(generated.line,generated.character,sourceIndex,actual.line,actual.character);
    }
    outputs.set(target,text+'\n//# sourceMappingURL=data:application/json;base64,'+Buffer.from(generator.toString()).toString('base64')+'\n');
  }
  for (const [original,text] of runtimeJsonInputs) {
    const target=path.join(output,path.relative(root,original));
    if(outputs.has(target))throw Error('Original JSON resource conflicts with compiler output.');
    outputs.set(target,text);
  }
  for(const [original,base] of extensionlessJsonInputs) {
    const target=path.join(output,path.relative(root,original)),emittedBase=path.join(output,path.relative(root,base));
    // Node tries the exact file and .js before .json. Do not let a copied
    // fallback replace a JavaScript entry, including one outside this emit.
    if(packageDataAliases.has(original) || outputs.has(target) || outputs.has(emittedBase) || outputs.has(emittedBase+'.js') || host.fileExists(base) || host.fileExists(base+'.js'))continue;
    const text=host.readFile(original);if(typeof text!=='string')throw Error('Original JSON resource is unavailable.');outputs.set(target,text);
  }
  for (const [original,alias] of packageDataAliases) {
    const source=path.join(output,path.relative(root,original)),target=path.join(output,path.relative(root,alias));
    const data=outputs.has(source)?outputs.get(source):host.readFile(original);
    if (outputs.has(target) && outputs.get(target)!==data) throw Error('Imported package metadata cannot be preserved in the run directory.');
    outputs.set(target,data);
  }
  verifySource();
  const suffix = /\.mts$/i.test(file) ? '.mjs' : /\.cts$/i.test(file) ? '.cjs' : '.js';
  const result = path.join(output, path.relative(root, file).replace(/\.(?:tsx?|mts|cts)$/i, suffix));
  if (!outputs.has(result)) throw Error('The compiler did not emit the selected file.');
  const scopes = new Map([[root, { type: 'commonjs' }]]);
  // Type declarations are compiler inputs, not output runtime packages. Only
  // sources that actually produced JS need mirrored package scopes.
  for (const sourceName of runtimeSources) {
    if (!inside(sourceName, root)) continue;
    for (let directory = path.dirname(sourceName); inside(directory, root); directory = path.dirname(directory)) {
      const manifest = path.join(directory, 'package.json');
      if (host.fileExists(manifest)) {
        const metadata = JSON.parse(host.readFile(manifest)), scope = { type: metadata.type === 'module' ? 'module' : 'commonjs' };
        // Node resolves package imports and self-references from the nearest
        // package scope. Preserve only the metadata needed for that resolution;
        // never copy scripts or execute project package lifecycle hooks.
        for (const key of ['name',...packageResolutionKeys]) if (Object.hasOwn(metadata,key)) scope[key]=key==='name'?metadata[key]:packageResolutionValue(key,metadata[key],directory);
        scopes.set(directory,scope);
      }
      if (directory === root) break;
    }
  }
  for (const [directory, scope] of scopes) {
    const target = path.join(output, path.relative(root, directory));
    const emittedType = emittedTypeFor(scope.type);
    const manifest = path.join(target, 'package.json');
    if (outputs.has(manifest)) {
      const originalText=outputs.get(manifest),metadata=JSON.parse(originalText.replace(/^\uFEFF/, ''));
      const metadataType = metadata.type === 'module' ? 'module' : 'commonjs';
      if (metadataType !== emittedType) throw Error('Imported package.json type conflicts with the emitted Node module format. Use the configured project runtime/build task.');
      if (packageDataAliases.has(path.join(directory,'package.json'))) {
        for(const key of packageResolutionKeys)if(Object.hasOwn(scope,key))metadata[key]=scope[key];
        outputs.set(manifest,(originalText.startsWith('\uFEFF')?'\uFEFF':'')+JSON.stringify(metadata));
      }
      continue;
    }
    outputs.set(manifest, JSON.stringify({ ...scope, type: emittedType }));
  }
  for(const [original,entry] of resolvedJsonData) {
    if(!entry.direct && [...entry.bases].every(base=>{const emitted=path.join(output,path.relative(root,base));return outputs.has(emitted)||outputs.has(emitted+'.js');}))continue;
    const bytes=entry.bytes;
    const alias=packageDataAliases.get(original),target=path.join(output,path.relative(root,alias||original));
    if(path.basename(original)==='package.json' && !alias && outputs.has(target)) {
      const raw=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')),scope=JSON.parse(outputs.get(target).replace(/^\uFEFF/,''));
      const type=value=>value.type==='module'?'module':'commonjs';
      if(type(raw)!==type(scope) || ['name',...packageResolutionKeys].some(key=>JSON.stringify(raw[key])!==JSON.stringify(scope[key])))
        throw Error('Resolved package metadata needs rewriting. Use the configured project runtime/build task.');
    }
    outputs.set(target,bytes);
  }
  if (outputFd !== undefined) {
    function invoke(mode, name, text) {
      const relative = path.relative(output, name);
      if (!inside(name, output) || !relative || path.isAbsolute(relative)) throw Error('Compiler output escaped its run directory.');
      const result = spawnSync(writerOptions.helper, [mode, relative], { input: text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe', outputFd], maxBuffer: 65536 });
      if (result.error || result.status !== 0) throw Error(`Compiler output directory changed or write failed: ${result.stderr?.trim() || result.error?.message || `helper status ${result.status}`}`);
    }
    // Check every target first; writes themselves repeat the checks atomically
    // relative to the original held directory, even if paths change later.
    for (const name of outputs.keys()) invoke('--ts-output-check-fd', name);
    for (const [name, text] of outputs) invoke('--ts-output-write-fd', name, text);
    const current = fs.lstatSync(output, { bigint: true });
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== outputIdentity.dev || current.ino !== outputIdentity.ino || fs.realpathSync(output) !== output) throw Error('Compiler output directory changed. Original output was retained.');
    verifySource();
    return result;
  }
  const directories = new Map();
  function inspect(directory, expected) {
    const stat = fs.lstatSync(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory || expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) throw Error('Compiler output directory changed or contains a link.');
    return stat;
  }
  directories.set(output, originalOutput);
  // Preflight every output parent before emitting any file. Create only one
  // component at a time, never following an existing project symlink.
  for (const name of outputs.keys()) {
    if (!inside(name, output)) throw Error('Compiler output escaped its run directory.');
    let parent = output;
    for (const component of path.relative(output, path.dirname(name)).split(path.sep).filter(Boolean)) {
      inspect(parent, directories.get(parent)); parent = path.join(parent, component);
      try { fs.mkdirSync(parent); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const stat = inspect(parent, directories.get(parent)); if (!directories.has(parent)) directories.set(parent, stat);
    }
    try { fs.lstatSync(name); throw Object.assign(Error('EEXIST: compiler output already exists.'), { code: 'EEXIST' }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const [name, text] of outputs) {
    let parent = output; inspect(parent, directories.get(parent));
    for (const component of path.relative(output, path.dirname(name)).split(path.sep).filter(Boolean)) { parent = path.join(parent, component); inspect(parent, directories.get(parent)); }
    const fd = fs.openSync(name, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o666);
    try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
  }
  verifySource();
  return result;
  } finally { try { if (sourceFd !== undefined) fs.closeSync(sourceFd); } finally { if (outputFd !== undefined) fs.closeSync(outputFd); } }
}
function localWriterOptions(env, platform) {
  if (env.YNX_WORKSPACE_MODE !== 'local') return {};
  if (platform !== 'darwin' || !path.isAbsolute(env.THEIA_APP_PROJECT_PATH || '')) throw Error('Secure TypeScript output is unavailable on this local platform.');
  return { helper: path.join(env.THEIA_APP_PROJECT_PATH, 'lib/backend/ynx-process-tree') };
}
function parseOutputIdentity(dev, ino) {
  if (![dev, ino].every(value => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,31})$/.test(value))) throw Error('Original compiler output identity is unavailable.');
  return { dev: BigInt(dev), ino: BigInt(ino) };
}
function parseSourceIdentity(dev, ino, size, mtimeNs, ctimeNs) {
  try {
    const identity = parseOutputIdentity(dev, ino), values = [size, mtimeNs, ctimeNs];
    if (values.every(value => value === undefined)) return identity; // legacy durable records
    if (!values.every(value => typeof value === 'string' && /^(?:0|-?[1-9][0-9]{0,31})$/.test(value)) || size.startsWith('-')) throw Error('Invalid source version');
    return { ...identity, size: BigInt(size), mtimeNs: BigInt(mtimeNs), ctimeNs: BigInt(ctimeNs) };
  } catch { throw Error('Original compiler source identity is unavailable.'); }
}
function parseProjectInputs(value) {
  if (value === undefined) return []; // legacy original task records
  try {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 32768) throw Error('Invalid manifest');
    const entries = JSON.parse(value); if (!Array.isArray(entries) || entries.length > 256) throw Error('Invalid manifest');
    const seen = new Set();
    return entries.map(entry => {
      if (!Array.isArray(entry) || entry.length !== 8 || !entry.slice(0,2).every(v => typeof v === 'string' && path.isAbsolute(v)) || seen.has(entry[0])) throw Error('Invalid entry');
      if (!entry.slice(2).every(v => typeof v === 'string' && /^(?:0|-?[1-9][0-9]{0,31})$/.test(v)) || entry.slice(2,6).some(v => v.startsWith('-'))) throw Error('Invalid identity');
      seen.add(entry[0]);const keys=['dev','ino','mode','size','mtimeNs','ctimeNs'], identity={};keys.forEach((key,i)=>identity[key]=BigInt(entry[i+2]));
      return { path: entry[0], realFile: entry[1], identity };
    });
  } catch (cause) { throw Error('Original TypeScript project input identities are unavailable.', { cause }); }
}
if (require.main === module) {
  try {
    const [root, file, output, dev, ino, sourceDev, sourceIno, sourceSize, sourceMtime, sourceCtime, projectInputs] = process.argv.slice(2);
    const ts = require('../runtime/typescript/lib/typescript.js');
    const options = localWriterOptions(process.env, process.platform);
    if (process.env.YNX_WORKSPACE_MODE === 'local') { options.expectedIdentity = parseOutputIdentity(dev, ino); options.expectedSourceIdentity = parseSourceIdentity(sourceDev, sourceIno, sourceSize, sourceMtime, sourceCtime); options.expectedProjectInputs = parseProjectInputs(projectInputs); }
    const result = compile(ts, root, file, output, options);
    console.log(`TypeScript ${ts.version}: ${result}`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { compile, localWriterOptions, parseOutputIdentity, parseSourceIdentity, parseProjectInputs };
