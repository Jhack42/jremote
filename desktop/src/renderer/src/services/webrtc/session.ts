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
    this.peer = new RTCPeerConnection(configuration)
    this.peer.addTransceiver('video', { direction: 'recvonly' })
    this.peer.addTransceiver('audio', { direction: 'recvonly' })
    this.peer.onicecandidate = (event) => {
      void transport
        .send({
          type: 'ice-candidate',
          sessionId: this.sessionId,
          candidate: event.candidate?.toJSON() ?? null
        })
        .catch((cause: unknown) => {
          this.callbacks.onError(
            cause instanceof Error ? cause : new Error('No se pudo enviar el candidato ICE.')
          )
        })
    }
    this.peer.ontrack = (event) => {
      const stream = this.remoteStream ?? (this.remoteStream = new MediaStream())
      if (!stream.getTracks().some((track) => track.id === event.track.id)) {
        stream.addTrack(event.track)
      }
      this.callbacks.onStream(stream)
    }
    this.peer.ondatachannel = (event) => {
      this.dataChannel = event.channel
      this.callbacks.onDataChannel(event.channel)
    }
    this.peer.onconnectionstatechange = () => {
      this.callbacks.onStateChange(this.peer.connectionState)
    }
    this.unsubscribe = transport.subscribe((message) => {
      if (message.sessionId !== this.sessionId) return
      void this.handleSignal(message, transport).catch((cause: unknown) => {
        this.callbacks.onError(
          cause instanceof Error ? cause : new Error('Error procesando señalización WebRTC.')
        )
      })
    })
  }

  async createOffer(transport: SignalingTransport): Promise<void> {
    const offer = await this.peer.createOffer()
    await this.peer.setLocalDescription(offer)
    if (!this.peer.localDescription) throw new Error('No se pudo crear la oferta WebRTC.')
    await transport.send({
      type: 'offer',
      sessionId: this.sessionId,
      description: this.peer.localDescription.toJSON()
    })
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

  get connectionState(): RTCPeerConnectionState {
    return this.peer.connectionState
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

  private async handleSignal(
    message: SignalingMessage,
    transport: SignalingTransport
  ): Promise<void> {
    if (
      message.type === 'ready' ||
      message.type === 'close' ||
      message.type === 'error' ||
      message.type === 'peer-state'
    )
      return

    if (message.type === 'ice-candidate') {
      if (!message.candidate) return
      if (!this.peer.remoteDescription) {
        this.pendingCandidates.push(message.candidate)
        return
      }
      await this.peer.addIceCandidate(message.candidate)
      return
    }

    await this.peer.setRemoteDescription(message.description)
    for (const candidate of this.pendingCandidates.splice(0)) {
      await this.peer.addIceCandidate(candidate)
    }
    if (message.type === 'offer') {
      const answer = await this.peer.createAnswer()
      await this.peer.setLocalDescription(answer)
      if (!this.peer.localDescription) throw new Error('No se pudo crear la respuesta WebRTC.')
      await transport.send({
        type: 'answer',
        sessionId: this.sessionId,
        description: this.peer.localDescription.toJSON()
      })
    }
  }
}
