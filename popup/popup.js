let peer;
let conn;

function log(msg) {
  const logBox = document.getElementById("log");
  logBox.value += msg + "\n";
  logBox.scrollTop = logBox.scrollHeight;
}

window.onload = () => {
  // Create a new Peer with random ID (using PeerServer cloud for now)
  peer = new Peer();

  peer.on("open", id => {
    document.getElementById("my-id").textContent = id;
    log("My ID: " + id);
  });

  peer.on("connection", c => {
    conn = c;
    setupConn();
    log("Incoming connection from " + c.peer);
  });

  document.getElementById("connect-btn").onclick = () => {
    const peerId = document.getElementById("peer-id-input").value;
    if (!peerId) return;
    conn = peer.connect(peerId);
    setupConn();
    log("Connecting to " + peerId);
  };
};

function setupConn() {
  conn.on("open", () => {
    log("Connection open with " + conn.peer);
    conn.send("Hello from " + peer.id);
  });

  conn.on("data", data => {
    log("Received: " + data);
  });

  conn.on("close", () => {
    log("Connection closed.");
  });
}
