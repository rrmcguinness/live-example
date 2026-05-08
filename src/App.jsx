import React, { useState, useRef, useEffect } from 'react';
import './App.css';

const App = () => {
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState('Disconnected');
  const [messages, setMessages] = useState([]);
  const wsRef = useRef(null);
  const audioCtxRef = useRef(null);
  const processorRef = useRef(null);
  const micStreamRef = useRef(null);
  const playbackSourceRef = useRef(null);

  const appName = 'grocery_assistant_live';
  const userId = 'user';
  const connect = async () => {
    setStatus('Creating session...');
    try {
      const response = await fetch(`http://localhost:8000/adk/apps/${appName}/users/${userId}/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });
      
      if (!response.ok) {
        throw new Error(`Failed to create session: ${response.statusText}`);
      }
      
      const sessionData = await response.json();
      const realSessionId = sessionData.id;
      console.log('Session created:', realSessionId);

      setStatus('Connecting...');
      const wsUrl = `ws://localhost:8000/run_live?app_name=${appName}&user_id=${userId}&session_id=${realSessionId}`;
      
      console.log('Connecting to:', wsUrl);
      wsRef.current = new WebSocket(wsUrl);

      wsRef.current.onopen = () => {
        setConnected(true);
        setStatus('Connected');
        console.log('WebSocket Connected');
        startAudio();
      };

      wsRef.current.onclose = (event) => {
        setConnected(false);
        setStatus('Disconnected');
        console.log('WebSocket Closed:', event);
        stopAudio();
      };

      wsRef.current.onerror = (error) => {
        setStatus('Error');
        console.error('WebSocket Error:', error);
      };

      wsRef.current.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          console.log('Received message:', data);
          setMessages((prev) => [...prev, { type: 'received', data }]);
          
          // Handle incoming audio if present
          handleIncomingAudio(data);
        } catch (e) {
          console.error('Error parsing message:', e);
        }
      };
    } catch (err) {
      console.error('Connection failed:', err);
      setStatus('Error');
    }
  };

  const disconnect = () => {
    if (wsRef.current) {
      wsRef.current.close();
    }
  };

  const startAudio = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;

      const audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      audioCtxRef.current = audioCtx;

      const source = audioCtx.createMediaStreamSource(stream);
      // 2048 buffer size, 1 input channel, 1 output channel
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;

      source.connect(processor);
      processor.connect(audioCtx.destination);

      processor.onaudioprocess = (e) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

        const inputData = e.inputBuffer.getChannelData(0);
        // Convert Float32 to Int16
        const pcmData = new Int16Array(inputData.length);
        for (let i = 0; i < inputData.length; i++) {
          pcmData[i] = Math.min(1, Math.max(-1, inputData[i])) * 0x7FFF;
        }

        const base64Data = arrayBufferToBase64(pcmData.buffer);
        
        // Construct the LiveRequest matching ADK expectation
        const liveRequest = {
          blob: {
            data: base64Data,
            mime_type: 'audio/pcm;rate=16000'
          }
        };

        wsRef.current.send(JSON.stringify(liveRequest));
      };
    } catch (err) {
      console.error('Failed to get microphone access:', err);
      setStatus('Mic Error');
    }
  };

  const stopAudio = () => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(track => track.stop());
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close();
    }
  };

  const handleIncomingAudio = (data) => {
    console.log('Handling incoming audio from data:', data);
    const parts = data.content?.parts || [];
    for (const part of parts) {
      console.log('Part:', part);
      if (part.inlineData && part.inlineData.data) {
        const base64Audio = part.inlineData.data;
        const mimeType = part.inlineData.mimeType;
        console.log('Found audio data with mimeType:', mimeType);
        
        if (mimeType && mimeType.startsWith('audio/')) {
          playAudioChunk(base64Audio, mimeType);
        }
      }
    }
  };

  const playAudioChunk = (base64Audio, mimeType) => {
    const audioCtx = audioCtxRef.current;
    if (!audioCtx) {
      console.warn('No audio context available');
      return;
    }

    console.log('Playing audio chunk, state:', audioCtx.state);
    const arrayBuffer = base64ToArrayBuffer(base64Audio);
    
    // Extract sample rate from mimeType if possible, e.g. "audio/pcm;rate=24000"
    let sampleRate = 24000; // Default
    if (mimeType && mimeType.includes('rate=')) {
      const match = mimeType.match(/rate=(\d+)/);
      if (match) {
        sampleRate = parseInt(match[1], 10);
        console.log('Extracted sample rate:', sampleRate);
      }
    }

    const int16Data = new Int16Array(arrayBuffer);
    const float32Data = new Float32Array(int16Data.length);
    
    for (let i = 0; i < int16Data.length; i++) {
      float32Data[i] = int16Data[i] / 0x7FFF;
    }

    const audioBuffer = audioCtx.createBuffer(1, float32Data.length, sampleRate);
    audioBuffer.getChannelData(0).set(float32Data);

    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioCtx.destination);
    source.start();
    console.log('Audio source started');
  };

  const arrayBufferToBase64 = (buffer) => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  };

  const base64ToArrayBuffer = (base64) => {
    // Normalize URL-safe base64 to standard base64
    let normalizedBase64 = base64.replace(/-/g, '+').replace(/_/g, '/');
    // Add missing padding
    const pad = normalizedBase64.length % 4;
    if (pad) {
      if (pad === 1) {
        throw new Error('Invalid base64 string');
      }
      normalizedBase64 += '='.repeat(4 - pad);
    }
    
    const binaryString = window.atob(normalizedBase64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  };

  return (
    <div className="app-container">
      <header className="app-header">
        <h1>Gemini Live Assistant</h1>
        <div className={`status-badge ${status.toLowerCase()}`}>{status}</div>
      </header>

      <main className="main-content">
        <div className="controls">
          {!connected ? (
            <button className="btn btn-connect" onClick={connect}>Connect</button>
          ) : (
            <button className="btn btn-disconnect" onClick={disconnect}>Disconnect</button>
          )}
        </div>

        <div className="transcript-container">
          <h2>Conversation Log</h2>
          <div className="log-window">
            {messages.map((msg, index) => (
              <div key={index} className={`log-message ${msg.type}`}>
                <pre>{JSON.stringify(msg.data, null, 2)}</pre>
              </div>
            ))}
            {messages.length === 0 && <div className="empty-log">No messages yet. Start speaking...</div>}
          </div>
        </div>
      </main>
    </div>
  );
};

export default App;
