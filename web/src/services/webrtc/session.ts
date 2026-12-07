export type SignalingMessage =
  | { type: 'offer' | 'answer'; sessionId: string; description: RTCSessionDescriptionInit }
  | { type: 'ice-candidate'; sessionId: string; candidate: RTCIceCandidateInit | null }
  | { type: 'ready'; sessionId: string }
  | { type: 'close'; sessionId: string; reason?: string; message?: string }
  | { type: 'error'; sessionId: string; status?: number; message: string }
  | { type: 'peer-state'; sessionId: string; state: 'connected' | 'failed'; message?: string }

export interface SignalingTransport {
  send(message: SignalingMessage): Promise<void>
  subscribe(listener: (message: SignalingMessage) => void): () => void
}

export interface WebRtcSessionCallbacks {
  onStream: (stream: MediaStream) => void
  onDataChannel: (channel: RTCDataChannel) => void
  onStateChange: (state: RTCPeerConnectionState) => void
  onError: (error: Error) => void
}

function videoCodecs(sdp?: string): string[] {
  if (!sdp) return []
  let inVideoSection = false
  const codecs = new Set<string>()
  for (const line of sdp.split(/\r?\n/)) {
    if (line.startsWith('m=')) {
      inVideoSection = line.startsWith('m=video ')
    } else if (inVideoSection && line.startsWith('a=rtpmap:')) {
      const codec = line.slice('a=rtpmap:'.length).split(' ')[1]
      if (codec) codecs.add(codec)
    }
  }
  return [...codecs]
}

export class WebRtcSession {
  private readonly peer: RTCPeerConnection
  private readonly pendingCandidates: RTCIceCandidateInit[] = []
  private readonly unsubscribe: () => void
  private dataChannel: RTCDataChannel | null = null
  private remoteStream: MediaStream | null = null

  constructor(
    private readonly sessionId: string,
    transport: SignalingTransport,
    private readonly callbacks: WebRtcSessionCallbacks,
    configuration: RTCConfiguration
  ) {
    console.info('[JRemote WebRTC] creando PeerConnection', { sessionId })
    this.peer = new RTCPeerConnection(configuration)
    this.peer.addTransceiver('video', { direction: 'recvonly' })
    this.peer.addTransceiver('audio', { direction: 'recvonly' })
    this.peer.onicecandidate = (event) => {
      void transport.send({
        type: 'ice-candidate',
        sessionId: this.sessionId,
        candidate: event.candidate?.toJSON() ?? null
      }).catch((cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error('No se pudo enviar el candidato ICE.')
        console.error('[JRemote WebRTC] no se pudo enviar candidato ICE', {
          sessionId: this.sessionId,
          error: error.message
        })
        this.callbacks.onError(error)
      })
    }
    this.peer.ontrack = (event) => {
      const stream = this.remoteStream ?? (this.remoteStream = new MediaStream())
      if (!stream.getTracks().some((track) => track.id === event.track.id)) {
        stream.addTrack(event.track)
      }
      console.info('[JRemote WebRTC] pista remota recibida', {
        sessionId: this.sessionId,
        trackId: event.track.id,
        kind: event.track.kind,
        streams: event.streams.length
      })
      this.callbacks.onStream(stream)
    }
    this.peer.ondatachannel = (event) => {
      this.dataChannel = event.channel
      this.callbacks.onDataChannel(event.channel)
    }
    this.peer.onconnectionstatechange = () => {
      console.info('[JRemote WebRTC] estado PeerConnection', {
        sessionId: this.sessionId,
        state: this.peer.connectionState
      })
      this.callbacks.onStateChange(this.peer.connectionState)
    }
    this.unsubscribe = transport.subscribe((message) => {
      if (message.sessionId !== this.sessionId) return
      void this.handleSignal(message, transport).catch((cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error('Error procesando señalización WebRTC.')
        console.error('[JRemote WebRTC] falló el procesamiento de señalización', {
          sessionId: this.sessionId,
          type: message.type,
          error: error.message
        })
        this.callbacks.onError(error)
      })
    })
  }

  async createOffer(transport: SignalingTransport): Promise<void> {
    console.info('[JRemote WebRTC] creando oferta', { sessionId: this.sessionId })
    const offer = await this.peer.createOffer()
    await this.peer.setLocalDescription(offer)
    console.info('[JRemote WebRTC] códecs de vídeo ofrecidos', {
      sessionId: this.sessionId,
      videoCodecs: videoCodecs(this.peer.localDescription?.sdp)
    })
    console.info('[JRemote WebRTC] enviando oferta; los candidatos ICE se enviarán por separado', {
      sessionId: this.sessionId
    })
    if (!this.peer.localDescription) throw new Error('No se pudo crear la oferta WebRTC.')
    await transport.send({
      type: 'offer',
      sessionId: this.sessionId,
      description: this.peer.localDescription.toJSON()
    })
    console.info('[JRemote WebRTC] oferta enviada', { sessionId: this.sessionId })
  }

  createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
    const channel = options
      ? this.peer.createDataChannel(label, options)
      : this.peer.createDataChannel(label)
    if (!this.dataChannel) this.dataChannel = channel
    this.callbacks.onDataChannel(channel)
    return channel
  }

  sendData(data: string | ArrayBuffer | Blob): void {
    if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('El canal de datos WebRTC no está abierto.')
    }
    if (typeof data === 'string') this.dataChannel.send(data)
    else if (data instanceof Blob) this.dataChannel.send(data)
    else this.dataChannel.send(data)
  }

  getStats(): Promise<RTCStatsReport> {
    return this.peer.getStats()
  }

  close(): void {
    this.unsubscribe()
    this.peer.onicecandidate = null
    this.peer.ontrack = null
    this.peer.ondatachannel = null
    this.peer.onconnectionstatechange = null
    this.dataChannel?.close()
    this.peer.close()
  }

  private async handleSignal(message: SignalingMessage, transport: SignalingTransport): Promise<void> {
    if (
      message.type === 'ready' ||
      message.type === 'close' ||
      message.type === 'error' ||
      message.type === 'peer-state'
    ) return

    if (message.type === 'ice-candidate') {
      if (!message.candidate) return
      if (!this.peer.remoteDescription) {
        this.pendingCandidates.push(message.candidate)
        console.debug('[JRemote WebRTC] candidato ICE en espera', {
          sessionId: this.sessionId,
          queued: this.pendingCandidates.length
        })
        return
      }
      await this.peer.addIceCandidate(message.candidate)
      return
    }

    if (message.type !== 'offer' && message.type !== 'answer') return
    console.info('[JRemote WebRTC] descripción remota recibida', {
      sessionId: this.sessionId,
      type: message.type,
      videoCodecs: videoCodecs(message.description.sdp)
    })
    await this.peer.setRemoteDescription(message.description)
    console.info('[JRemote WebRTC] descripción remota aplicada', {
      sessionId: this.sessionId,
      type: message.type,
      queuedCandidates: this.pendingCandidates.length
    })
    for (const candidate of this.pendingCandidates.splice(0)) {
      await this.peer.addIceCandidate(candidate)
    }
    if (message.type === 'offer') {
      const answer = await this.peer.createAnswer()
      await this.peer.setLocalDescription(answer)
      if (!this.peer.localDescription) throw new Error('No se pudo crear la respuesta WebRTC.')
      console.info('[JRemote WebRTC] códecs de vídeo de la respuesta', {
        sessionId: this.sessionId,
        videoCodecs: videoCodecs(this.peer.localDescription.sdp)
      })
      await transport.send({
        type: 'answer',
        sessionId: this.sessionId,
        description: this.peer.localDescription.toJSON()
      })
      console.info('[JRemote WebRTC] respuesta enviada', { sessionId: this.sessionId })
    }
  }

}
