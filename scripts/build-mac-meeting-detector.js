// Builds the macOS native helpers (meeting detector and Calendar helper).
// The file and npm script keep the meeting-detector name so package.json call sites don't change.
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

if (process.platform !== 'darwin') {
  process.exit(0)
}

const repoRoot = path.resolve(__dirname, '..')

// Must match mac.minimumSystemVersion in electron-builder.yml. Without it the
// binaries are stamped with the build machine's macOS version.
const MACOS_DEPLOYMENT_TARGET = '14.0'

const targets = [
  {
    name: 'mac meeting detector',
    source: 'native/mac-meeting-detector/mac-meeting-detector.mm',
    output: 'native/mac-meeting-detector/bin/mac-meeting-detector',
    compiler: 'clang++',
    flags: ['-std=c++17'],
    frameworks: ['AppKit', 'CoreAudio']
  },
  {
    name: 'mac calendar helper',
    source: 'native/mac-calendar-helper/mac-calendar-helper.m',
    output: 'native/mac-calendar-helper/bin/mac-calendar-helper',
    compiler: 'clang',
    flags: [],
    frameworks: ['Foundation', 'EventKit', 'AppKit']
  }
]

const pendingTargets = targets.filter(
  (target) =>
    !isUpToDate(path.join(repoRoot, target.output), [
      path.join(repoRoot, target.source),
      __filename
    ])
)

if (pendingTargets.length === 0) {
  process.exit(0)
}

const sdkPath = readXcrunOutput(['--sdk', 'macosx', '--show-sdk-path'])
if (!sdkPath) {
  console.error('Could not resolve the macOS SDK for the native macOS helpers.')
  process.exit(1)
}

for (const target of pendingTargets) {
  buildTarget(target)
}

function buildTarget(target) {
  const compilerPath = readXcrunOutput(['--find', target.compiler])
  if (!compilerPath) {
    console.error(`Could not resolve Xcode command line tools for ${target.name}.`)
    process.exit(1)
  }

  const sourcePath = path.join(repoRoot, target.source)
  const outputPath = path.join(repoRoot, target.output)
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })

  const result = spawnSync(
    compilerPath,
    [
      ...target.flags,
      '-O2',
      '-fobjc-arc',
      `-mmacosx-version-min=${MACOS_DEPLOYMENT_TARGET}`,
      '-isysroot',
      sdkPath,
      sourcePath,
      '-o',
      outputPath,
      ...target.frameworks.flatMap((framework) => ['-framework', framework])
    ],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env
    }
  )

  if (result.status !== 0) {
    console.error(`Failed to build ${target.name}.`)
    process.exit(result.status ?? 1)
  }
}

function readXcrunOutput(args) {
  const result = spawnSync('xcrun', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  })

  if (result.status !== 0) return null
  return result.stdout.trim() || null
}

function isUpToDate(outputFile, inputs) {
  if (!fs.existsSync(outputFile)) return false

  const outputMtime = fs.statSync(outputFile).mtimeMs
  return inputs.every((input) => fs.existsSync(input) && fs.statSync(input).mtimeMs <= outputMtime)
}
