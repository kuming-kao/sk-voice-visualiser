import { useRef, useMemo, useState, useEffect, useCallback } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

// Global audio store - bypasses React rendering entirely for real-time performance
const audioStore = {
  bass: 0,
  mid: 0,
  high: 0,
  isActive: false,
  isMuted: false,     // Mute state
  sensitivity: 1.0,   // User-adjustable sensitivity (0.5 - 2.0)
  noiseGate: 0.08,    // Threshold below which audio is ignored
  animationSpeed: 3.0 // Overall animation speed multiplier (0.1 - 5.0)
}

// Reset audio store values
function resetAudioStore() {
  audioStore.bass = 0
  audioStore.mid = 0
  audioStore.high = 0
}

// Audio analyzer hook
function useAudioAnalyzer() {
  const [isReady, setIsReady] = useState(false)
  const [currentMic, setCurrentMic] = useState('')
  const [availableMics, setAvailableMics] = useState([])
  const [selectedDeviceId, setSelectedDeviceId] = useState(null)
  const analyzerRef = useRef(null)
  const dataArrayRef = useRef(null)
  const audioContextRef = useRef(null)
  const rafRef = useRef(null)
  const streamRef = useRef(null)
  const sourceRef = useRef(null)

  // Load available microphones
  const loadMicrophones = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const audioInputs = devices.filter(d => d.kind === 'audioinput')
      console.log('Available audio inputs:', audioInputs)
      setAvailableMics(audioInputs)
      return audioInputs
    } catch (err) {
      console.error('Failed to enumerate devices:', err)
      return []
    }
  }, [])

  const startAnalyzing = useCallback(async (deviceId = null) => {
    try {
      console.log('Requesting microphone access...', deviceId ? `Device: ${deviceId}` : 'Default')
      
      // Check if getUserMedia is available
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        console.error('getUserMedia not supported in this browser')
        return false
      }
      
      // Reset audio values when switching
      resetAudioStore()
      
      // Stop existing stream if any
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop())
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
      }
      
      // Build audio constraints
      const audioConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
        channelCount: 1
      }
      
      // Add device ID if specified
      if (deviceId) {
        audioConstraints.deviceId = { exact: deviceId }
      }
      
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: audioConstraints
      })
      streamRef.current = stream
      
      // Get updated device list (labels are now available after permission)
      const mics = await loadMicrophones()
      
      // Check stream tracks
      const tracks = stream.getAudioTracks()
      const trackSettings = tracks[0]?.getSettings()
      console.log('Using device:', trackSettings?.deviceId)
      console.log('Track label:', tracks[0]?.label)
      
      setCurrentMic(tracks[0]?.label || 'Unknown Microphone')
      setSelectedDeviceId(trackSettings?.deviceId || null)
      
      // Create or reuse audio context
      if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
        audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)()
      }
      
      // Resume audio context if suspended
      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume()
      }
      
      // Disconnect old source if exists
      if (sourceRef.current) {
        sourceRef.current.disconnect()
      }
      
      sourceRef.current = audioContextRef.current.createMediaStreamSource(stream)
      
      if (!analyzerRef.current) {
        analyzerRef.current = audioContextRef.current.createAnalyser()
        analyzerRef.current.fftSize = 256
        analyzerRef.current.smoothingTimeConstant = 0.3
        analyzerRef.current.minDecibels = -90
        analyzerRef.current.maxDecibels = -10
      }
      
      sourceRef.current.connect(analyzerRef.current)
      
      const bufferLength = analyzerRef.current.frequencyBinCount
      if (!dataArrayRef.current) {
        dataArrayRef.current = new Uint8Array(bufferLength)
      }
      
      console.log('Audio analyzer setup complete')
      
      let frameCount = 0
      const analyze = () => {
        if (!analyzerRef.current || !dataArrayRef.current) return
        
        // Skip audio processing when muted
        if (audioStore.isMuted) {
          audioStore.bass = audioStore.bass * 0.9  // Fade out smoothly
          audioStore.mid = audioStore.mid * 0.9
          audioStore.high = audioStore.high * 0.9
          rafRef.current = requestAnimationFrame(analyze)
          return
        }
        
        analyzerRef.current.getByteFrequencyData(dataArrayRef.current)
        const data = dataArrayRef.current
        
        // Calculate frequency bands
        let bassSum = 0, midSum = 0, highSum = 0
        
        for (let i = 0; i < 6; i++) bassSum += data[i] || 0
        for (let i = 6; i < 50; i++) midSum += data[i] || 0
        for (let i = 50; i < bufferLength; i++) highSum += data[i] || 0
        
        // Normalize (values already 0-255 from getByteFrequencyData)
        let rawBass = bassSum / (6 * 255)
        let rawMid = midSum / (44 * 255)
        let rawHigh = highSum / ((bufferLength - 50) * 255)
        
        // Apply noise gate - ignore audio below threshold
        const gate = audioStore.noiseGate
        rawBass = rawBass > gate ? (rawBass - gate) / (1 - gate) : 0
        rawMid = rawMid > gate ? (rawMid - gate) / (1 - gate) : 0
        rawHigh = rawHigh > gate ? (rawHigh - gate) / (1 - gate) : 0
        
        // Log raw data occasionally to debug
        frameCount++
        if (frameCount % 120 === 0) {
          console.log('Audio (gated):', { 
            bass: rawBass.toFixed(3), 
            mid: rawMid.toFixed(3), 
            high: rawHigh.toFixed(3) 
          })
        }
        
        // Apply sensitivity and smoothing - responsive but smooth
        const attack = 0.15  // Moderate rise - responds to speech
        const release = 0.96  // Smooth decay - fades gently
        const sensitivity = audioStore.sensitivity
        
        // Bass
        const targetBass = Math.min(1, rawBass * sensitivity * 1.5)
        audioStore.bass = targetBass > audioStore.bass 
          ? audioStore.bass + (targetBass - audioStore.bass) * attack
          : audioStore.bass * release
        
        // Mid  
        const targetMid = Math.min(1, rawMid * sensitivity * 1.8)
        audioStore.mid = targetMid > audioStore.mid
          ? audioStore.mid + (targetMid - audioStore.mid) * attack
          : audioStore.mid * release
        
        // High
        const targetHigh = Math.min(1, rawHigh * sensitivity * 1.2)
        audioStore.high = targetHigh > audioStore.high
          ? audioStore.high + (targetHigh - audioStore.high) * attack
          : audioStore.high * release
        
        // Clamp values and check for NaN
        audioStore.bass = Math.max(0, Math.min(1, audioStore.bass)) || 0
        audioStore.mid = Math.max(0, Math.min(1, audioStore.mid)) || 0
        audioStore.high = Math.max(0, Math.min(1, audioStore.high)) || 0
        
        rafRef.current = requestAnimationFrame(analyze)
      }
      
      audioStore.isActive = true
      analyze()
      setIsReady(true)
      return true
    } catch (err) {
      console.error('Failed to access microphone:', err)
      return false
    }
  }, [loadMicrophones])

  const switchMicrophone = useCallback(async (deviceId) => {
    console.log('Switching to microphone:', deviceId)
    await startAnalyzing(deviceId)
  }, [startAnalyzing])

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop())
      }
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close()
      }
      audioStore.isActive = false
    }
  }, [])

  return { 
    isReady, 
    startAnalyzing, 
    currentMic, 
    availableMics, 
    selectedDeviceId,
    switchMicrophone 
  }
}

// Gradient color palette
const colorPalette = [
  new THREE.Color('#00d4ff'),
  new THREE.Color('#0099ff'),
  new THREE.Color('#6633ff'),
  new THREE.Color('#cc33ff'),
  new THREE.Color('#ff3399'),
  new THREE.Color('#ff3333'),
  new THREE.Color('#ff6600'),
]

function getGradientColor(t) {
  const adjustedT = ((t % 1) + 1) % 1
  const scaledT = adjustedT * (colorPalette.length - 1)
  const index = Math.floor(scaledT)
  const blend = scaledT - index
  
  const color1 = colorPalette[index]
  const color2 = colorPalette[Math.min(index + 1, colorPalette.length - 1)]
  
  return new THREE.Color().lerpColors(color1, color2, blend)
}

// Perlin noise
function noise3D(x, y, z) {
  const p = [151,160,137,91,90,15,131,13,201,95,96,53,194,233,7,225,140,36,103,30,69,142,8,99,37,240,21,10,23,190,6,148,247,120,234,75,0,26,197,62,94,252,219,203,117,35,11,32,57,177,33,88,237,149,56,87,174,20,125,136,171,168,68,175,74,165,71,134,139,48,27,166,77,146,158,231,83,111,229,122,60,211,133,230,220,105,92,41,55,46,245,40,244,102,143,54,65,25,63,161,1,216,80,73,209,76,132,187,208,89,18,169,200,196,135,130,116,188,159,86,164,100,109,198,173,186,3,64,52,217,226,250,124,123,5,202,38,147,118,126,255,82,85,212,207,206,59,227,47,16,58,17,182,189,28,42,223,183,170,213,119,248,152,2,44,154,163,70,221,153,101,155,167,43,172,9,129,22,39,253,19,98,108,110,79,113,224,232,178,185,112,104,218,246,97,228,251,34,242,193,238,210,144,12,191,179,162,241,81,51,145,235,249,14,239,107,49,192,214,31,181,199,106,157,184,84,204,176,115,121,50,45,127,4,150,254,138,236,205,93,222,114,67,29,24,72,243,141,128,195,78,66,215,61,156,180]
  
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10)
  const lerp = (a, b, t) => a + t * (b - a)
  
  const X = Math.floor(x) & 255
  const Y = Math.floor(y) & 255
  const Z = Math.floor(z) & 255
  
  x -= Math.floor(x)
  y -= Math.floor(y)
  z -= Math.floor(z)
  
  const u = fade(x)
  const v = fade(y)
  const w = fade(z)
  
  const A = p[X] + Y
  const AA = p[A & 255] + Z
  const AB = p[(A + 1) & 255] + Z
  const B = p[(X + 1) & 255] + Y
  const BA = p[B & 255] + Z
  const BB = p[(B + 1) & 255] + Z
  
  const grad = (hash, x, y, z) => {
    const h = hash & 15
    const u = h < 8 ? x : y
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v)
  }
  
  return lerp(
    lerp(
      lerp(grad(p[AA & 255], x, y, z), grad(p[BA & 255], x - 1, y, z), u),
      lerp(grad(p[AB & 255], x, y - 1, z), grad(p[BB & 255], x - 1, y - 1, z), u),
      v
    ),
    lerp(
      lerp(grad(p[(AA + 1) & 255], x, y, z - 1), grad(p[(BA + 1) & 255], x - 1, y, z - 1), u),
      lerp(grad(p[(AB + 1) & 255], x, y - 1, z - 1), grad(p[(BB + 1) & 255], x - 1, y - 1, z - 1), u),
      v
    ),
    w
  )
}

// Organic blob boundary function - creates flowing, amoeba-like shape
function getBlobRadius(angle, time, bass = 0, mid = 0, high = 0) {
  // Multiple layers of noise for organic shape
  const baseRadius = 0.46
  
  // Slow-moving large-scale deformation (the main blob shape)
  const blob1 = noise3D(Math.cos(angle) * 0.8 + time * 0.08, Math.sin(angle) * 0.8, time * 0.06) * 0.16
  const blob2 = noise3D(Math.cos(angle * 2) * 0.6 + 10, Math.sin(angle * 2) * 0.6, time * 0.1) * 0.1
  const blob3 = noise3D(Math.cos(angle * 3) * 0.5 + 20, Math.sin(angle * 3) * 0.5, time * 0.12) * 0.06
  
  // Faster rippling detail
  const ripple = Math.sin(angle * 4 + time * 0.5) * 0.03
  const ripple2 = Math.sin(angle * 6 - time * 0.4) * 0.02
  
  // --- AUDIO-REACTIVE SHAPE CHANGES ---
  
  // Primary effect: Direct radial expansion when speaking
  // Values coming in are already scaled (bass ~0-2.5, mid ~0-2, high ~0-1.5)
  const totalAudio = (bass + mid + high) / 6  // Normalize to ~0-1 range
  const radialExpand = totalAudio * 0.5  // Strong outward push - very noticeable expansion
  
  // Secondary: Gentle organic wobble that follows the expansion
  const bassWobble = Math.sin(angle * 2 + time * 0.6) * (bass / 2.5) * 0.08
  const midWave = Math.sin(angle * 3 - time * 0.5) * (mid / 2) * 0.05
  
  // Combine - expansion is the main effect
  const audioShape = radialExpand + bassWobble + midWave
  
  return baseRadius + blob1 + blob2 + blob3 + ripple + ripple2 + audioShape
}

// Main particle system - Grid-based for halftone pattern, blob-masked for organic shape
function HalftoneParticles() {
  const meshRef = useRef()
  const gridSize = 70  // Dense grid for clear halftone pattern
  const count = gridSize * gridSize
  
  // Smoothed audio values for extra-calm visuals
  const smoothedAudio = useRef({ bass: 0, mid: 0, high: 0 })
  
  // Smoothed mouse position for gentle cursor interaction
  const smoothedMouse = useRef({ x: 0, y: 0 })
  const { pointer } = useThree()
  
  const { basePositions, dummy, tempColor } = useMemo(() => {
    const basePositions = []
    const dummy = new THREE.Object3D()
    const tempColor = new THREE.Color()
    
    // Create regular grid - this gives us the halftone pattern
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const px = (x / (gridSize - 1) - 0.5) * 12
        const py = (y / (gridSize - 1) - 0.5) * 12
        basePositions.push({ x: px, y: py })
      }
    }
    
    return { basePositions, dummy, tempColor }
  }, [gridSize])

  // Initialize instance matrices and colors
  useEffect(() => {
    if (!meshRef.current) return
    
    for (let i = 0; i < count; i++) {
      dummy.position.set(basePositions[i].x, basePositions[i].y, 0)
      dummy.scale.setScalar(0.01)
      dummy.updateMatrix()
      meshRef.current.setMatrixAt(i, dummy.matrix)
      meshRef.current.setColorAt(i, new THREE.Color('#ffffff'))
    }
    meshRef.current.instanceMatrix.needsUpdate = true
    meshRef.current.instanceColor.needsUpdate = true
  }, [count, basePositions, dummy])

  useFrame((state, delta) => {
    if (!meshRef.current) return
    
    // Apply animation speed multiplier
    const rawTime = state.clock.getElapsedTime()
    const time = rawTime * audioStore.animationSpeed
    
    // Read directly from global store with safety checks
    const bass = Math.max(0, Math.min(1, audioStore.bass)) || 0
    const mid = Math.max(0, Math.min(1, audioStore.mid)) || 0
    const high = Math.max(0, Math.min(1, audioStore.high)) || 0
    const isActive = audioStore.isActive
    
    // Extra smoothing layer - responsive but smooth
    const smoothFactor = 1 - Math.pow(0.08, delta)  // Slightly faster response to feel connected to voice
    smoothedAudio.current.bass += (bass - smoothedAudio.current.bass) * smoothFactor
    smoothedAudio.current.mid += (mid - smoothedAudio.current.mid) * smoothFactor
    smoothedAudio.current.high += (high - smoothedAudio.current.high) * smoothFactor
    
    // Smooth mouse position for gentle cursor interaction
    const mouseSmooth = 1 - Math.pow(0.05, delta)  // Very smooth for gentle feel
    smoothedMouse.current.x += (pointer.x * 4 - smoothedMouse.current.x) * mouseSmooth  // Scale to match scene
    smoothedMouse.current.y += (pointer.y * 4 - smoothedMouse.current.y) * mouseSmooth
    const mouseX = smoothedMouse.current.x
    const mouseY = smoothedMouse.current.y
    
    // Use smoothed values for all visual effects
    const smoothBass = smoothedAudio.current.bass
    const smoothMid = smoothedAudio.current.mid
    const smoothHigh = smoothedAudio.current.high
    
    // Apply audio effects with smoothed values
    const bassEffect = isActive ? smoothBass * 2.5 : 0
    const midEffect = isActive ? smoothMid * 2.0 : 0
    const highEffect = isActive ? smoothHigh * 1.5 : 0
    const totalAudio = bassEffect + midEffect + highEffect
    
    // Audio affects color animation speed (used in noise time multipliers)
    
    // Sample step for calculating surface gradients
    const sampleStep = 1 / gridSize
    
    for (let i = 0; i < count; i++) {
      const ix = i % gridSize
      const iy = Math.floor(i / gridSize)
      
      // Normalized grid coordinates (0 to 1)
      const nx = ix / (gridSize - 1)
      const ny = iy / (gridSize - 1)
      
      // Center-relative coordinates (-0.5 to 0.5)
      const cx = nx - 0.5
      const cy = ny - 0.5
      
      // Polar coordinates from center
      const distFromCenter = Math.sqrt(cx * cx + cy * cy) * 2  // 0 to ~0.7 for corners
      const angle = Math.atan2(cy, cx)
      
      // Get the organic blob boundary for this angle - now audio-reactive
      const blobRadius = getBlobRadius(angle, time, bassEffect, midEffect, highEffect)
      
      // Check if this grid point is inside the blob
      const isInsideBlob = distFromCenter < blobRadius
      const distToBoundary = blobRadius - distFromCenter
      const edgeSoftness = Math.max(0, Math.min(1, distToBoundary * 12))  // Soft edge falloff
      
      // Base position with subtle organic displacement
      let px = basePositions[i].x
      let py = basePositions[i].y
      let pz = 0
      
      // Gentle flowing displacement (keeps grid structure but adds movement)
      const flowStrength = 0.3
      const flowX = noise3D(nx * 2 + time * 0.12, ny * 2, time * 0.1) * flowStrength
      const flowY = noise3D(nx * 2 + 50, ny * 2 + time * 0.12, time * 0.08) * flowStrength
      px += flowX
      py += flowY
      
      // Z-depth: very subtle - depth illusion comes from size/shape, not actual Z
      // Keep dots mostly on same plane to avoid chaotic stacking
      const baseCurve = -Math.pow(distFromCenter, 2) * 0.15
      const noiseZ = noise3D(nx * 2 + time * 0.08, ny * 2, time * 0.1) * 0.05
      pz = baseCurve + noiseZ
      
      // Central void - organic blob shape that morphs with the container
      const baseVoidRadius = 0.14 + bassEffect * 0.04
      
      // Add noise to void boundary for organic shape (similar to outer blob)
      const voidNoise1 = noise3D(Math.cos(angle) * 0.6 + time * 0.1, Math.sin(angle) * 0.6, time * 0.08) * 0.04
      const voidNoise2 = noise3D(Math.cos(angle * 2) * 0.5 + 15, Math.sin(angle * 2) * 0.5, time * 0.12) * 0.025
      const voidNoise3 = noise3D(Math.cos(angle * 3) * 0.4 + 25, Math.sin(angle * 3) * 0.4 + time * 0.06, time * 0.1) * 0.015
      
      // Organic void radius varies by angle
      const voidRadius = baseVoidRadius + voidNoise1 + voidNoise2 + voidNoise3
      const voidEdge = 0.08  // Fade zone
      
      // Smooth fade: 0 at center, gradually increases to 1 outside void
      let voidFalloff
      if (distFromCenter < voidRadius - voidEdge) {
        // Inside the void - completely hidden
        voidFalloff = 0
      } else if (distFromCenter < voidRadius + voidEdge) {
        // In the fade zone - smooth transition
        const fadeProgress = (distFromCenter - (voidRadius - voidEdge)) / (voidEdge * 2)
        voidFalloff = Math.pow(fadeProgress, 1.3)  // Slightly faster fade-in
      } else {
        // Outside the fade zone - fully visible
        voidFalloff = 1
      }
      
      // Audio reactive - very gentle, smooth displacement
      // Bass creates slow breathing - minimal direct dot movement
      const bassBreath = Math.sin(time * 0.5) * bassEffect * 0.02
      px += cx * bassBreath
      py += cy * bassBreath
      
      // High frequency shimmer
      const shimmer = noise3D(nx * 5 + time * 1.5, ny * 5, time * 2)
      px += shimmer * highEffect * 0.15
      py += shimmer * highEffect * 0.15
      
      // Cursor interaction - organic push with soft edges
      const dxMouse = px - mouseX
      const dyMouse = py - mouseY
      const distToMouse = Math.sqrt(dxMouse * dxMouse + dyMouse * dyMouse)
      const mouseRadius = 3.5  // Tighter radius for focused effect
      if (distToMouse < mouseRadius && distToMouse > 0.01) {
        // Smooth quadratic falloff - visible push that fades nicely
        const falloff = 1 - distToMouse / mouseRadius
        const softFalloff = falloff * falloff  // Quadratic for more visible effect
        // Noise variation breaks up the circular pattern
        const pushNoise = noise3D(nx * 3 + time * 0.2, ny * 3, time * 0.15) * 0.25 + 0.75
        const pushStrength = softFalloff * 0.5 * pushNoise  // Strong visible push
        px += (dxMouse / distToMouse) * pushStrength
        py += (dyMouse / distToMouse) * pushStrength
      }
      
      // --- VERY SUBTLE ELLIPSE DEFORMATION ---
      // Create gentle mesh-like effect based on flow direction, not steep gradients
      // This gives depth illusion without chaotic z-stacking
      
      // Flow direction based on position and time (organic movement)
      const flowAngle = noise3D(nx * 1.5 + time * 0.05, ny * 1.5, time * 0.08) * Math.PI
      const flowStrengthLocal = noise3D(nx * 2 + 10, ny * 2 + time * 0.06, time * 0.1)
      
      // Very subtle stretch - maintains circular feel
      const maxStretch = 1.15  // Maximum 15% stretch - keeps dots looking circular
      const stretchAmount = Math.abs(flowStrengthLocal) * 0.12  // Very gentle
      const stretchFactor = 1 + Math.min(stretchAmount, maxStretch - 1)
      const squashFactor = 1 / Math.sqrt(stretchFactor)  // Maintain area
      
      // Use flow angle for rotation (not steep gradient angle)
      const gradientAngle = flowAngle + angle * 0.3  // Blend with radial direction
      
      // Base scale - halftone effect: dots are largest in middle band, smaller toward center and edges
      // This creates the fade-to-void effect
      const optimalDist = 0.28  // Distance where dots are largest (adjusted for smaller void)
      const distFromOptimal = Math.abs(distFromCenter - optimalDist)
      let baseScale = 0.09 - distFromOptimal * 0.06
      baseScale = Math.max(0.035, baseScale)  // Minimum size
      
      // Subtle size variation for texture
      baseScale *= 0.9 + Math.abs(Math.sin(distFromCenter * 4 + angle * 2 + time * 0.2)) * 0.2
      
      // Audio response - very subtle size change to preserve halftone pattern
      baseScale *= 1 + midEffect * 0.08
      baseScale *= 1 + bassEffect * 0.04
      
      // Apply blob mask - particles outside blob are invisible
      baseScale *= edgeSoftness
      
      // Void falloff
      baseScale *= voidFalloff
      
      // Hide particles completely outside blob
      if (!isInsideBlob) {
        baseScale = 0
      }
      
      baseScale = Math.max(0, baseScale)
      
      // Apply ellipse deformation (stretch in gradient direction, squash perpendicular)
      const scaleX = baseScale * stretchFactor
      const scaleY = baseScale * squashFactor
      
      // Color - lava lamp style with visible gradients across the surface
      // Constant speed - no audio acceleration to avoid strobe effect
      const colorNoise1 = noise3D(nx * 1.8 + time * 0.04, ny * 1.8, time * 0.035) // Main color regions
      const colorNoise2 = noise3D(nx * 1.2 + 30 + time * 0.05, ny * 1.2 + 30, time * 0.04) // Secondary flow
      const colorNoise3 = noise3D(nx * 0.8 + 60, ny * 0.8 + time * 0.03, time * 0.045) // Slow underlying drift
      
      // Blend layers - balance between variation and smoothness
      const rawColorT = colorNoise1 * 0.4 + colorNoise2 * 0.35 + colorNoise3 * 0.25
      
      // Wider range to show more of the color palette across the surface
      const colorT = rawColorT * 0.7 + 0.5
      const color = getGradientColor(colorT)
      
      // Brightness
      const brightness = 1 + bassEffect * 0.2 + midEffect * 0.15
      tempColor.setRGB(
        Math.min(1, color.r * brightness),
        Math.min(1, color.g * brightness),
        Math.min(1, color.b * brightness)
      )
      
      // Update instance with position, rotation, and non-uniform scale
      dummy.position.set(px, py, pz)
      dummy.rotation.set(0, 0, gradientAngle)  // Rotate to align with surface slope
      dummy.scale.set(scaleX, scaleY, 1)
      dummy.updateMatrix()
      meshRef.current.setMatrixAt(i, dummy.matrix)
      meshRef.current.setColorAt(i, tempColor)
    }
    
    meshRef.current.instanceMatrix.needsUpdate = true
    if (meshRef.current.instanceColor) {
      meshRef.current.instanceColor.needsUpdate = true
    }
  })

  return (
    <instancedMesh ref={meshRef} args={[null, null, count]} frustumCulled={false}>
      <circleGeometry args={[1, 24]} />
      <meshBasicMaterial 
        toneMapped={false}
      />
    </instancedMesh>
  )
}

// Simple white background
function GradientBackground() {
  return (
    <mesh position={[0, 0, -10]}>
      <planeGeometry args={[40, 40]} />
      <meshBasicMaterial color="#ffffff" toneMapped={false} />
    </mesh>
  )
}

// Debug overlay to show audio levels and mic selector - Figma design
function DebugOverlay({ currentMic, availableMics, selectedDeviceId, onMicChange, isMuted, onMuteToggle, isActive }) {
  const [levels, setLevels] = useState({ bass: 0, mid: 0, high: 0 })
  const [sensitivity, setSensitivity] = useState(audioStore.sensitivity)
  const [noiseGate, setNoiseGate] = useState(audioStore.noiseGate)
  const [animationSpeed, setAnimationSpeed] = useState(audioStore.animationSpeed)
  
  useEffect(() => {
    const interval = setInterval(() => {
      setLevels({
        bass: audioStore.bass.toFixed(3),
        mid: audioStore.mid.toFixed(3),
        high: audioStore.high.toFixed(3)
      })
    }, 100)
    return () => clearInterval(interval)
  }, [])
  
  const handleSensitivityChange = (value) => {
    const val = parseFloat(value)
    setSensitivity(val)
    audioStore.sensitivity = val
  }
  
  const handleNoiseGateChange = (value) => {
    const val = parseFloat(value)
    setNoiseGate(val)
    audioStore.noiseGate = val
  }
  
  const handleAnimationSpeedChange = (value) => {
    const val = parseFloat(value)
    setAnimationSpeed(val)
    audioStore.animationSpeed = val
  }
  
  if (!isActive) return null
  
  // Design tokens from Figma
  const colors = {
    text: '#1c2330',
    textMuted: '#5a6881',
    border: '#eaecf1',
    pink: '#e60278',
    background: '#ffffff'
  }
  
  // Custom slider styles - pink fill with pink thumb
  const sliderStyle = (value, min, max) => ({
    width: '100%',
    height: 4,
    borderRadius: 8,
    appearance: 'none',
    WebkitAppearance: 'none',
    background: `linear-gradient(to right, ${colors.pink} ${((value - min) / (max - min)) * 100}%, ${colors.border} ${((value - min) / (max - min)) * 100}%)`,
    cursor: 'pointer',
    outline: 'none'
  })
  
  // Audio level bar styles - dark fill
  const levelBarStyle = (value) => ({
    width: `${Math.min(100, value * 100)}%`,
    height: '100%',
    background: colors.text,
    borderRadius: 8,
    transition: 'width 0.05s'
  })
  
  return (
    <>
      {/* Styles for debug panel */}
      <style>{`
        .debug-slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 16px;
          height: 16px;
          border-radius: 50%;
          background: ${colors.pink};
          cursor: pointer;
          border: none;
          box-shadow: 0 1px 3px rgba(0,0,0,0.15);
        }
        
        .debug-slider::-moz-range-thumb {
          width: 16px;
          height: 16px;
          border-radius: 50%;
          background: ${colors.pink};
          cursor: pointer;
          border: none;
          box-shadow: 0 1px 3px rgba(0,0,0,0.15);
        }
        
        .mute-button {
          transition: opacity 0.15s ease;
        }
        
        .mute-button:hover {
          opacity: 0.8;
        }
        
        .enable-mic-button {
          transition: all 0.2s ease;
        }
        
        .debug-panel {
          animation: slideIn 0.3s ease-out;
        }
        
        @keyframes slideIn {
          from {
            opacity: 0;
            transform: translateY(20px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
      
      <div 
        className="debug-panel"
        style={{
          position: 'absolute',
          bottom: 20,
          left: 20,
          fontFamily: '"Red Hat Mono", monospace',
          background: colors.background,
          border: `1px solid ${colors.border}`,
          borderRadius: 16,
          padding: '48px 24px 56px 24px',
          zIndex: 100,
          width: 358
        }}>
        {/* Microphone */}
        <div style={{ marginBottom: 48 }}>
          <label style={{
            display: 'block',
            marginBottom: 12,
            color: colors.text,
            fontSize: 14,
            fontWeight: 600
          }}>
            Microphone
          </label>
          <div style={{
            position: 'relative',
            background: '#F7F8FB',
            border: `1px solid ${colors.border}`,
            borderRadius: 6,
            height: 40
          }}>
            <select
              value={selectedDeviceId || ''}
              onChange={(e) => onMicChange(e.target.value)}
              style={{
                width: '100%',
                height: '100%',
                padding: '0 40px 0 12px',
                background: 'transparent',
                border: 'none',
                color: colors.text,
                fontSize: 12,
                fontFamily: '"Red Hat Mono", monospace',
                cursor: 'pointer',
                outline: 'none',
                appearance: 'none',
                WebkitAppearance: 'none',
                textOverflow: 'ellipsis',
                overflow: 'hidden',
                whiteSpace: 'nowrap'
              }}
            >
              {availableMics.map((mic) => (
                <option key={mic.deviceId} value={mic.deviceId}>
                  {mic.label || `Microphone ${mic.deviceId.slice(0, 8)}...`}
                </option>
              ))}
            </select>
            {/* Chevron icon - positioned absolutely */}
            <svg 
              width="20" 
              height="20" 
              viewBox="0 0 20 20" 
              fill="none"
              style={{
                position: 'absolute',
                right: 12,
                top: '50%',
                transform: 'translateY(-50%)',
                pointerEvents: 'none'
              }}
            >
              <path d="M7.29102 8.54163C7.04992 8.54163 6.83031 8.68029 6.72668 8.89804C6.62307 9.11571 6.65391 9.37363 6.80595 9.56071L9.51427 12.894C9.63293 13.0401 9.81118 13.125 9.99935 13.125C10.1876 13.125 10.3658 13.0401 10.4844 12.894L13.1928 9.56071C13.3448 9.37363 13.3757 9.11571 13.272 8.89804C13.1684 8.68029 12.9488 8.54163 12.7077 8.54163H7.29102Z" fill={colors.text}/>
            </svg>
          </div>
        </div>
        
        {/* Sliders section */}
        <div style={{ marginBottom: 48 }}>
          {/* Sensitivity */}
          <div style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <label style={{ color: colors.text, fontSize: 14, fontWeight: 600 }}>
                Sensitivity
              </label>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>
                {sensitivity.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min="0.2"
              max="3"
              step="0.1"
              value={sensitivity}
              onChange={(e) => handleSensitivityChange(e.target.value)}
              className="debug-slider"
              style={sliderStyle(sensitivity, 0.2, 3)}
            />
          </div>
          
          {/* Background noise */}
          <div style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <label style={{ color: colors.text, fontSize: 14, fontWeight: 600 }}>
                Background noise
              </label>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>
                {(noiseGate * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="0.3"
              step="0.01"
              value={noiseGate}
              onChange={(e) => handleNoiseGateChange(e.target.value)}
              className="debug-slider"
              style={sliderStyle(noiseGate, 0, 0.3)}
            />
          </div>
          
          {/* Animation speed */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <label style={{ color: colors.text, fontSize: 14, fontWeight: 600 }}>
                Animation speed
              </label>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>
                {animationSpeed.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min="0.1"
              max="5"
              step="0.1"
              value={animationSpeed}
              onChange={(e) => handleAnimationSpeedChange(e.target.value)}
              className="debug-slider"
              style={sliderStyle(animationSpeed, 0.1, 5)}
            />
          </div>
        </div>
        
        {/* Audio levels */}
        <div style={{ marginBottom: 56 }}>
          <label style={{
            display: 'block',
            marginBottom: 24,
            color: colors.text,
            fontSize: 14,
            fontWeight: 600
          }}>
            Audio levels
          </label>
          
          {/* Bass */}
          <div style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ color: colors.text, fontSize: 14, fontWeight: 400 }}>Bass</span>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>{levels.bass}</span>
            </div>
            <div style={{
              width: '100%',
              height: 4,
              background: colors.border,
              borderRadius: 8,
              overflow: 'hidden'
            }}>
              <div style={levelBarStyle(levels.bass)} />
            </div>
          </div>
          
          {/* Mid */}
          <div style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ color: colors.text, fontSize: 14, fontWeight: 400 }}>Mid</span>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>{levels.mid}</span>
            </div>
            <div style={{
              width: '100%',
              height: 4,
              background: colors.border,
              borderRadius: 8,
              overflow: 'hidden'
            }}>
              <div style={levelBarStyle(levels.mid)} />
            </div>
          </div>
          
          {/* High */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ color: colors.text, fontSize: 14, fontWeight: 400 }}>High</span>
              <span style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>{levels.high}</span>
            </div>
            <div style={{
              width: '100%',
              height: 4,
              background: colors.border,
              borderRadius: 8,
              overflow: 'hidden'
            }}>
              <div style={levelBarStyle(levels.high)} />
            </div>
          </div>
        </div>
        
        {/* Mute/Unmute Button */}
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button
            onClick={onMuteToggle}
            className="mute-button"
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              border: isMuted ? 'none' : `1px solid ${colors.border}`,
              background: isMuted ? colors.text : '#F7F8FB',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            {isMuted ? (
              // Microphone Off Icon (muted state - white icon on dark bg)
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                <path d="M14.1675 9.16667C14.1675 9.60883 14.0986 10.0348 13.9711 10.4347L6.75586 3.21945C7.51964 2.27246 8.68948 1.66667 10.0008 1.66667C12.3021 1.66667 14.1675 3.53215 14.1675 5.83333V9.16667Z" fill="white"/>
                <path d="M1.91107 1.91074C2.23651 1.58531 2.76414 1.58531 3.08958 1.91074L18.0896 16.9107C18.415 17.2362 18.415 17.7638 18.0896 18.0892C17.7642 18.4147 17.2365 18.4147 16.9111 18.0892L14.2035 15.3817C13.3025 16.0025 12.1867 16.482 10.8337 16.6237V17.5C10.8337 17.9602 10.4606 18.3333 10.0003 18.3333C9.54008 18.3333 9.16699 17.9602 9.16699 17.5V16.624C6.20572 16.3153 4.41626 14.3965 3.47991 12.9537C3.22937 12.5676 3.33923 12.0515 3.72531 11.801C4.11138 11.5504 4.62745 11.6603 4.87798 12.0463C5.74433 13.3813 7.33358 15 10.0003 15C11.2201 15 12.2053 14.6645 12.9994 14.1776L11.7642 12.9424C11.2282 13.1932 10.63 13.3333 10.0003 13.3333C7.69915 13.3333 5.83367 11.4678 5.83367 9.16667V7.01186L1.91107 3.08926C1.58563 2.76382 1.58563 2.23618 1.91107 1.91074Z" fill="white"/>
              </svg>
            ) : (
              // Microphone On Icon (unmuted state - dark icon on light bg)
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
                <path d="M10.0006 1.66667C7.69947 1.66667 5.83398 3.53215 5.83398 5.83333V9.16667C5.83398 11.4678 7.69947 13.3333 10.0006 13.3333C12.3018 13.3333 14.1673 11.4678 14.1673 9.16667V5.83333C14.1673 3.53215 12.3018 1.66667 10.0006 1.66667Z" fill={colors.text}/>
                <path d="M4.87915 12.0463C4.62862 11.6603 4.11254 11.5504 3.72648 11.801C3.3404 12.0515 3.23053 12.5676 3.48108 12.9537C4.41743 14.3965 6.20688 16.3153 9.16816 16.624V17.5C9.16816 17.9602 9.54124 18.3333 10.0015 18.3333C10.4617 18.3333 10.8348 17.9602 10.8348 17.5V16.624C13.7962 16.3153 15.5856 14.3965 16.5219 12.9537C16.7725 12.5676 16.6626 12.0515 16.2765 11.801C15.8905 11.5504 15.3744 11.6603 15.1238 12.0463C14.2575 13.3813 12.6682 15 10.0015 15C7.33475 15 5.74549 13.3813 4.87915 12.0463Z" fill={colors.text}/>
              </svg>
            )}
          </button>
        </div>
      </div>
    </>
  )
}

// Main component
export default function VoiceVisualizer() {
  const { 
    isReady, 
    startAnalyzing, 
    currentMic, 
    availableMics, 
    selectedDeviceId,
    switchMicrophone 
  } = useAudioAnalyzer()
  const [showButton, setShowButton] = useState(true)
  const [buttonFading, setButtonFading] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const [buttonHovered, setButtonHovered] = useState(false)
  const [buttonActive, setButtonActive] = useState(false)

  const handleEnableMic = async () => {
    setButtonFading(true)
    const success = await startAnalyzing()
    if (success) {
      setTimeout(() => setShowButton(false), 500)
    } else {
      setButtonFading(false)
      alert('Could not access microphone. Please check your browser permissions.')
    }
  }

  const handleMicChange = (deviceId) => {
    switchMicrophone(deviceId)
  }
  
  const handleMuteToggle = () => {
    const newMutedState = !isMuted
    setIsMuted(newMutedState)
    audioStore.isMuted = newMutedState
    // When muted, zero out the audio values
    if (newMutedState) {
      audioStore.bass = 0
      audioStore.mid = 0
      audioStore.high = 0
    }
  }

  return (
    <div style={{ 
      width: '100vw',
      height: '100vh',
      background: '#ffffff',
      overflow: 'hidden',
      position: 'relative'
    }}>
      <Canvas
        camera={{ position: [0, 0, 10], fov: 55 }}
        gl={{ 
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
          toneMapping: THREE.NoToneMapping
        }}
        dpr={[1, 2]}
      >
        <color attach="background" args={['#ffffff']} />
        <GradientBackground />
        <HalftoneParticles />
      </Canvas>
      
      <DebugOverlay 
        currentMic={currentMic}
        availableMics={availableMics}
        selectedDeviceId={selectedDeviceId}
        onMicChange={handleMicChange}
        isMuted={isMuted}
        onMuteToggle={handleMuteToggle}
        isActive={isReady}
      />
      
      {showButton && (
        <>
          {/* Background blur overlay */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)',
              background: 'rgba(255, 255, 255, 0.3)',
              zIndex: 99,
              opacity: buttonFading ? 0 : 1,
              transition: 'opacity 0.5s ease',
              pointerEvents: 'none'
            }}
          />
          
          {/* Enable microphone button */}
          <button
            onClick={handleEnableMic}
            className="enable-mic-button"
            onMouseEnter={() => setButtonHovered(true)}
            onMouseLeave={() => { setButtonHovered(false); setButtonActive(false); }}
            onMouseDown={() => setButtonActive(true)}
            onMouseUp={() => setButtonActive(false)}
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: buttonActive ? 'translate(-50%, -50%) scale(0.98)' : 'translate(-50%, -50%)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              height: 64,
              paddingLeft: 30,
              paddingRight: 32,
              fontSize: 16,
              fontWeight: 600,
              fontFamily: '"Red Hat Mono", monospace',
              color: '#ffffff',
              background: buttonActive ? '#A00043' : buttonHovered ? '#C6005B' : '#e60278',
              border: 'none',
              borderRadius: 999,
              cursor: 'pointer',
              transition: 'all 0.2s ease',
              opacity: buttonFading ? 0 : 1,
              pointerEvents: buttonFading ? 'none' : 'auto',
              zIndex: 100
            }}
          >
            {/* Microphone icon (white) */}
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path d="M10.0006 1.66667C7.69947 1.66667 5.83398 3.53215 5.83398 5.83333V9.16667C5.83398 11.4678 7.69947 13.3333 10.0006 13.3333C12.3018 13.3333 14.1673 11.4678 14.1673 9.16667V5.83333C14.1673 3.53215 12.3018 1.66667 10.0006 1.66667Z" fill="white"/>
              <path d="M4.87915 12.0463C4.62862 11.6603 4.11254 11.5504 3.72648 11.801C3.3404 12.0515 3.23053 12.5676 3.48108 12.9537C4.41743 14.3965 6.20688 16.3153 9.16816 16.624V17.5C9.16816 17.9602 9.54124 18.3333 10.0015 18.3333C10.4617 18.3333 10.8348 17.9602 10.8348 17.5V16.624C13.7962 16.3153 15.5856 14.3965 16.5219 12.9537C16.7725 12.5676 16.6626 12.0515 16.2765 11.801C15.8905 11.5504 15.3744 11.6603 15.1238 12.0463C14.2575 13.3813 12.6682 15 10.0015 15C7.33475 15 5.74549 13.3813 4.87915 12.0463Z" fill="white"/>
            </svg>
            Enable microphone
          </button>
        </>
      )}
    </div>
  )
}
