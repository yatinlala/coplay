// Chrome runs the timers of a page that has been hidden for some minutes only once per minute. The
// engine and the ad detection would then react up to a minute late. A page with an open data
// channel is exempt, but the connection of the party belongs to another document. This page
// therefore keeps a channel to itself, which carries no data and contacts no server.
export function keepAwake() {
  const a = new RTCPeerConnection(), b = new RTCPeerConnection();
  a.onicecandidate = ({candidate}) => { if (candidate) void b.addIceCandidate(candidate).catch(() => {}); };
  b.onicecandidate = ({candidate}) => { if (candidate) void a.addIceCandidate(candidate).catch(() => {}); };
  a.createDataChannel('awake');
  async function connect() {
    await a.setLocalDescription();
    if (a.localDescription) await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription();
    if (b.localDescription) await a.setRemoteDescription(b.localDescription);
  }
  // Closing the page or the party during this exchange rejects it.
  connect().catch(() => {});
  return () => {
    a.close();
    b.close();
  };
}
