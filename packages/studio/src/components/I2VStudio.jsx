import React, { useState, useEffect, useRef } from "react";
import { Zap, List, Play, CheckCircle, RefreshCcw } from "lucide-react";

export default function I2VStudio({ apiKey, anthropicKey }) {
  const [jobs, setJobs] = useState([]);
  const [activeJobId, setActiveJobId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Form State
  const [prompt, setPrompt] = useState("");

  // Job Stream State
  const [logs, setLogs] = useState([]);
  const [status, setStatus] = useState("idle");
  const esRef = useRef(null);

  // Poll for jobs on mount
  useEffect(() => {
    fetchJobs();
  }, []);

  const fetchJobs = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/i2v/jobs", {
        headers: {
          "x-fal-key": apiKey || "",
          "x-anthropic-key": anthropicKey || "",
        },
      });
      if (res.ok) {
        const data = await res.json();
        // Assuming data is { jobs: [...] } or just [...]
        setJobs(Array.isArray(data) ? data : data.jobs || []);
      }
    } catch (err) {
      console.error("Failed to fetch jobs:", err);
    } finally {
      setLoading(false);
    }
  };

  const createJob = async (e) => {
    e.preventDefault();
    if (!prompt) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/i2v/jobs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-fal-key": apiKey || "",
          "x-anthropic-key": anthropicKey || "",
        },
        body: JSON.stringify({ prompt }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to create job");
      }

      const data = await res.json();
      setActiveJobId(data.job_id || data.id);
      setPrompt("");
      fetchJobs();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const approveJob = async (jobId) => {
    try {
      const res = await fetch(`/api/i2v/jobs/${jobId}/approve`, {
        method: "POST",
        headers: {
          "x-fal-key": apiKey || "",
          "x-anthropic-key": anthropicKey || "",
        },
      });
      if (!res.ok) throw new Error("Approval failed");
      fetchJobs();
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    if (!activeJobId) return;

    setStatus("running");
    setLogs([]);
    setError(null);

    const es = new EventSource(`/api/i2v/jobs/${activeJobId}/stream`);
    esRef.current = es;

    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        setLogs((prev) => [...prev, event]);

        if (event.status === "completed" || event.type === "complete") {
          setStatus("completed");
          es.close();
          fetchJobs();
        } else if (event.status === "failed" || event.type === "error") {
          setStatus("failed");
          setError(event.error || event.message || "Job failed");
          es.close();
        } else if (event.status === "pending_review") {
          setStatus("pending_review");
        }
      } catch (err) {
        console.error("Parse error:", err);
      }
    };

    es.onerror = () => {
      es.close();
      setStatus("disconnected");
    };

    return () => es.close();
  }, [activeJobId]);

  return (
    <div className="h-full w-full p-6 flex flex-col" style={{ backgroundColor: "#0a0a0f", overflowY: "auto" }}>
      <div className="max-w-5xl mx-auto w-full">

        {/* Header */}
        <div className="text-center mb-10 pt-8">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium mb-4"
            style={{ backgroundColor: "rgba(34, 211, 238, 0.1)", border: "1px solid rgba(34, 211, 238, 0.2)", color: "#22d3ee" }}>
            <Zap size={12} />
            Powered by i2v Platform
          </div>
          <h1 className="text-4xl font-black tracking-tight mb-4 text-white">
            Reel <span className="bg-clip-text text-transparent bg-gradient-to-r from-cyan-400 to-blue-500">Studio</span>
          </h1>
          <p className="text-sm font-light mb-8" style={{ color: "#94a3b8" }}>
            Create and manage advanced Idea-to-Video pipelines
          </p>
        </div>

        {error && (
          <div className="mb-6 px-4 py-3 rounded-xl text-sm bg-red-500/10 border border-red-500/30 text-red-400">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Create Job & Status */}
          <div className="lg:col-span-1 space-y-6">
            <div className="p-5 rounded-2xl border border-white/10 bg-white/5">
              <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
                <Play size={16} className="text-cyan-400" />
                New Pipeline
              </h2>
              <form onSubmit={createJob} className="space-y-4">
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Enter your idea..."
                  className="w-full bg-black/40 border border-white/10 rounded-xl p-3 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-cyan-500/50"
                  rows={4}
                />
                <button
                  type="submit"
                  disabled={loading || !prompt}
                  className="w-full bg-cyan-500 hover:bg-cyan-400 text-black font-semibold py-2.5 rounded-xl transition-colors disabled:opacity-50"
                >
                  {loading ? "Starting..." : "Generate"}
                </button>
              </form>
            </div>

            {/* Active Job Logs */}
            {activeJobId && (
              <div className="p-5 rounded-2xl border border-white/10 bg-white/5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-sm font-semibold text-white">Live Status</h2>
                  <span className={`text-xs px-2 py-1 rounded-full ${
                    status === 'running' ? 'bg-blue-500/20 text-blue-400' :
                    status === 'completed' ? 'bg-green-500/20 text-green-400' :
                    status === 'failed' ? 'bg-red-500/20 text-red-400' :
                    'bg-yellow-500/20 text-yellow-400'
                  }`}>
                    {status}
                  </span>
                </div>
                <div className="h-48 overflow-y-auto space-y-2 font-mono text-[11px]">
                  {logs.map((log, i) => (
                    <div key={i} className="text-white/60">
                      <span className="text-cyan-400 mr-2">&gt;</span>
                      {log.message || log.stage || JSON.stringify(log)}
                    </div>
                  ))}
                  {logs.length === 0 && <div className="text-white/30 italic">Connecting to stream...</div>}
                </div>

                {status === "pending_review" && (
                  <button
                    onClick={() => approveJob(activeJobId)}
                    className="w-full mt-4 flex items-center justify-center gap-2 bg-green-500 hover:bg-green-400 text-black font-semibold py-2 rounded-xl transition-colors"
                  >
                    <CheckCircle size={14} /> Approve & Continue
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right Column: Job List */}
          <div className="lg:col-span-2">
            <div className="p-5 rounded-2xl border border-white/10 bg-white/5 h-full min-h-[400px]">
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                  <List size={16} className="text-cyan-400" />
                  Recent Jobs
                </h2>
                <button onClick={fetchJobs} className="text-white/40 hover:text-white transition-colors">
                  <RefreshCcw size={14} className={loading ? "animate-spin" : ""} />
                </button>
              </div>

              {jobs.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-white/30 text-sm">
                  No jobs found.
                </div>
              ) : (
                <div className="space-y-3">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      onClick={() => setActiveJobId(job.id)}
                      className={`p-4 rounded-xl border cursor-pointer transition-all ${
                        activeJobId === job.id
                          ? "border-cyan-500/50 bg-cyan-500/5"
                          : "border-white/5 bg-black/20 hover:border-white/10"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-mono text-cyan-400/70">{job.id}</span>
                        <span className="text-[10px] uppercase tracking-wider text-white/40 bg-white/5 px-2 py-0.5 rounded">
                          {job.status}
                        </span>
                      </div>
                      <p className="text-sm text-white/80 line-clamp-1">{job.prompt || "No prompt"}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
