import React, { useState, useEffect, useRef } from "react";
import IdeaForm from "./microdrama/IdeaForm";
import PipelineProgress from "./microdrama/PipelineProgress";
import VideoResult from "./microdrama/VideoResult";
import ReviewArtifacts from "./microdrama/ReviewArtifacts";
import { Film, Zap, GitBranch, Layers, ArrowLeft } from "lucide-react";

const BACKEND_OFFLINE_MESSAGE =
  "MicroDrama Backend is not running! Please start the Python server on port 8000.";

async function readPayload(response) {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return response.json();
  }

  const text = await response.text();
  return {
    error: text || `Unexpected response type: ${contentType || "unknown"}`,
  };
}

function messageFromPayload(payload, fallback) {
  return payload?.detail || payload?.error || payload?.message || fallback;
}

export default function MicroDramaStudio({ apiKey, anthropicKey, useBackendKeys = false }) {
  const [jobId, setJobId] = useState(null);

  // Form State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);

  // Progress State
  const [events, setEvents] = useState([]);
  const [status, setStatus] = useState("running"); // running | completed | failed
  const [videoUrl, setVideoUrl] = useState(null);
  const [progress, setProgress] = useState(0);
  const [currentMessage, setCurrentMessage] = useState("Starting pipeline...");
  const [logs, setLogs] = useState([]);
  const [artifacts, setArtifacts] = useState(null);
  const [isProceeding, setIsProceeding] = useState(false);
  const [streamVersion, setStreamVersion] = useState(0);
  const esRef = useRef(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const existingJobId = params.get("job");
    if (!existingJobId) return;

    fetch(`/api/microdrama/result/${existingJobId}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    })
      .then(async (res) => {
        const data = await readPayload(res);
        if (!res.ok) {
          throw new Error(messageFromPayload(data, "Failed to load job"));
        }
        return data;
      })
      .then((data) => {
        setJobId(existingJobId);
        setStatus(data.status || "running");
        setVideoUrl(data.video_url || null);
        setError(data.error || null);
        setArtifacts(data.artifacts || null);
        setProgress(data.status === "completed" ? 100 : data.status === "review_ready" ? 70 : 0);
        setCurrentMessage(data.status === "review_ready" ? "Review ready" : "Loaded job");
        if (!["completed", "failed", "review_ready"].includes(data.status)) {
          setStreamVersion((value) => value + 1);
        }
      })
      .catch((err) => {
        setError(err.message);
      });
  }, []);

  const handleSubmit = async (formData) => {
    setIsSubmitting(true);
    setError(null);
    setArtifacts(null);
    setVideoUrl(null);
    setProgress(0);
    setStatus("running");
    setCurrentMessage("Preparing review...");
    try {
      // First, check if the Python backend is running
      const healthRes = await fetch("/api/microdrama/health", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const healthPayload = await readPayload(healthRes);
      if (!healthRes.ok) {
        throw new Error(messageFromPayload(healthPayload, BACKEND_OFFLINE_MESSAGE));
      }

      // Use proxy path /api/microdrama/...
      const res = await fetch("/api/microdrama/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(useBackendKeys || !apiKey ? {} : { "x-fal-key": apiKey }),
          ...(useBackendKeys || !anthropicKey ? {} : { "x-anthropic-key": anthropicKey })
        },
        body: JSON.stringify(formData),
      });

      const data = await readPayload(res);
      if (!res.ok) {
        throw new Error(messageFromPayload(data, "Failed to start generation"));
      }
      if (!data.job_id) {
        throw new Error("MicroDrama backend did not return a job id.");
      }
      setJobId(data.job_id);
      setStreamVersion((value) => value + 1);
    } catch (err) {
      setError(err.message);
      setIsSubmitting(false);
    }
  };

  const handleProceed = async () => {
    if (!jobId || isProceeding) return;
    setIsProceeding(true);
    setError(null);
    setStatus("running");
    setCurrentMessage("Generating reviewed video...");
    try {
      const res = await fetch(`/api/microdrama/preview/${jobId}/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(useBackendKeys || !apiKey ? {} : { "x-fal-key": apiKey }),
          ...(useBackendKeys || !anthropicKey ? {} : { "x-anthropic-key": anthropicKey })
        },
      });
      const data = await readPayload(res);
      if (!res.ok) {
        throw new Error(messageFromPayload(data, "Failed to start video generation"));
      }
      setStreamVersion((value) => value + 1);
    } catch (err) {
      setStatus("review_ready");
      setError(err.message);
      setIsProceeding(false);
    }
  };

  useEffect(() => {
    if (!jobId) return;
    if (streamVersion === 0 && ["completed", "failed", "review_ready"].includes(status)) return;

    // Reset progress state when jobId changes
    setStatus("running");
    setProgress(0);
    setCurrentMessage("Starting pipeline...");
    setLogs([]);
    setVideoUrl(null);
    setError(null);
    setEvents([]);

    const es = new EventSource(`/api/microdrama/status/${jobId}`);
    esRef.current = es;

    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        setEvents((prev) => [...prev, event]);
        setLogs((prev) => [
          ...prev,
          {
            time: new Date().toLocaleTimeString(),
            message: event.message || event.stage || "",
            type: event.type,
          },
        ]);

        if (event.type === "artifact") {
          setArtifacts((prev) => ({
            ...(prev || {}),
            [event.stage]: event.data,
          }));
        } else if (event.type === "progress") {
          setProgress(event.progress || 0);
          setCurrentMessage(event.message || "");
        } else if (event.type === "review_ready") {
          setProgress(event.progress || 70);
          setStatus("review_ready");
          setArtifacts(event.artifacts);
          setCurrentMessage(event.message || "Review ready");
          setIsSubmitting(false);
          setIsProceeding(false);
          es.close();
        } else if (event.type === "complete") {
          setProgress(100);
          setStatus("completed");
          setVideoUrl(event.video_url);
          if (event.artifacts) setArtifacts(event.artifacts);
          setCurrentMessage("Video generation complete!");
          setIsSubmitting(false);
          setIsProceeding(false);
          es.close();
        } else if (event.type === "error") {
          setStatus("failed");
          setError(event.message || "Generation failed");
          setCurrentMessage("Generation failed");
          setIsSubmitting(false);
          setIsProceeding(false);
          es.close();
        }
      } catch (err) {
        console.error("Failed to parse SSE event:", err);
      }
    };

    es.onerror = () => {
      if (status !== "completed") {
        fetch(`/api/microdrama/result/${jobId}`, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        })
          .then(async (r) => {
            const data = await readPayload(r);
            if (!r.ok) {
              throw new Error(messageFromPayload(data, BACKEND_OFFLINE_MESSAGE));
            }
            return data;
          })
          .then((data) => {
            if (data.status === "completed") {
              setStatus("completed");
              setVideoUrl(data.video_url);
              if (data.artifacts) setArtifacts(data.artifacts);
              setProgress(100);
            } else if (data.status === "failed") {
              setStatus("failed");
              setError(data.error || "Unknown error");
            } else if (data.status === "review_ready") {
              setStatus("review_ready");
              setArtifacts(data.artifacts);
              setProgress(70);
            }
          })
          .catch((err) => {
            setStatus("failed");
            setError(err.message || BACKEND_OFFLINE_MESSAGE);
            setCurrentMessage("Generation status unavailable");
            setIsSubmitting(false);
            setIsProceeding(false);
          });
      }
      es.close();
    };

    return () => {
      es.close();
    };
  }, [jobId, streamVersion]);

  return (
    <div className="h-full w-full flex flex-col items-center p-6" style={{ backgroundColor: "#0a0a0f", overflowY: "auto" }}>
      {/* If no jobId, show the submission form */}
      {!jobId ? (
        <div className="w-full max-w-4xl relative">
          <div className="text-center mb-10 pt-8">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium mb-4"
              style={{ backgroundColor: "rgba(124, 58, 237, 0.15)", border: "1px solid rgba(124, 58, 237, 0.3)", color: "#a78bfa" }}>
              <Zap size={12} />
              Powered by Fal &amp; Anthropic
            </div>

            <h1 className="text-5xl font-black tracking-tight mb-4 text-white">
              <span className="bg-clip-text text-transparent bg-gradient-to-r from-purple-400 to-indigo-500">MicroDrama AI</span>
            </h1>
            <p className="text-lg font-light mb-8" style={{ color: "#94a3b8" }}>
              Agentic AI Video Generation
            </p>

            <div className="flex flex-wrap justify-center gap-3 mb-10">
              {[
                { icon: <Film size={14} />, label: "Screenwriter Agent" },
                { icon: <GitBranch size={14} />, label: "Storyboard Artist" },
                { icon: <Layers size={14} />, label: "Frame Generator" },
                { icon: <Zap size={14} />, label: "Video Generator" },
              ].map((f) => (
                <div
                  key={f.label}
                  className="flex items-center gap-2 px-4 py-2 rounded-full text-sm"
                  style={{
                    backgroundColor: "#12121a",
                    border: "1px solid #22223a",
                    color: "#94a3b8",
                  }}
                >
                  <span style={{ color: "#7c3aed" }}>{f.icon}</span>
                  {f.label}
                </div>
              ))}
            </div>
          </div>

          <div className="max-w-2xl mx-auto mb-20">
            {error && (
              <div
                className="mb-6 px-4 py-3 rounded-xl text-sm"
                style={{
                  backgroundColor: "rgba(239, 68, 68, 0.1)",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  color: "#fca5a5",
                }}
              >
                {error}
              </div>
            )}
            <IdeaForm onSubmit={handleSubmit} isSubmitting={isSubmitting} />
          </div>
        </div>
      ) : (
        /* If jobId exists, show progress */
        <div className="w-full max-w-4xl relative pt-4 pb-20">
          <div className="mb-6 flex items-center justify-between">
            <button
              onClick={() => {
                setJobId(null);
                setIsSubmitting(false);
                setIsProceeding(false);
                setArtifacts(null);
                setVideoUrl(null);
                setError(null);
              }}
              className="flex items-center gap-2 text-sm transition-colors"
              style={{ color: "#6b7280" }}
            >
              <ArrowLeft size={16} /> Back to Form
            </button>
            <span className="text-sm" style={{ color: "#4b5563" }}>
              Job: <span style={{ color: "#7c3aed", fontFamily: "monospace" }}>{jobId}</span>
            </span>
          </div>

          {/* Video Result */}
          {status === "completed" && videoUrl && (
            <div className="mb-10 animate-slide-up">
              <VideoResult videoUrl={videoUrl} jobId={jobId} />
            </div>
          )}

          {/* Error */}
          {status === "failed" && error && (
            <div
              className="mb-10 p-5 rounded-2xl animate-slide-up"
              style={{
                backgroundColor: "rgba(239, 68, 68, 0.08)",
                border: "1px solid rgba(239, 68, 68, 0.25)",
              }}
            >
              <p className="text-sm font-medium mb-1" style={{ color: "#fca5a5" }}>
                Generation Failed
              </p>
              <p className="text-sm" style={{ color: "#9ca3af" }}>
                {error}
              </p>
            </div>
          )}

          {error && status === "review_ready" && (
            <div
              className="mb-6 px-4 py-3 rounded-xl text-sm"
              style={{
                backgroundColor: "rgba(239, 68, 68, 0.1)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                color: "#fca5a5",
              }}
            >
              {error}
            </div>
          )}

          {artifacts && (
            <div className="mb-10 animate-slide-up">
              <ReviewArtifacts
                artifacts={artifacts}
                onProceed={status === "review_ready" ? handleProceed : null}
                isProceeding={isProceeding}
              />
            </div>
          )}

          {/* Progress */}
          <PipelineProgress
            progress={progress}
            currentMessage={currentMessage}
            status={status}
            logs={logs}
          />
        </div>
      )}
    </div>
  );
}
