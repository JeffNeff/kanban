// Provider dispatch for the Jarvis realtime transport seam. Picks the concrete
// implementation from the session descriptor's provider while the rest of Jarvis
// depends only on the `JarvisRealtimeTransport` interface.
import { createGeminiLiveTransport } from "./gemini-live-transport";
import type { JarvisRealtimeTransport, JarvisRealtimeTransportOptions } from "./jarvis-realtime-transport";
import { createOpenAiWebrtcTransport } from "./openai-webrtc-transport";

export function createJarvisRealtimeTransport(options: JarvisRealtimeTransportOptions): JarvisRealtimeTransport {
	if (options.session.provider === "openai-realtime") {
		return createOpenAiWebrtcTransport(options);
	}
	return createGeminiLiveTransport(options);
}
