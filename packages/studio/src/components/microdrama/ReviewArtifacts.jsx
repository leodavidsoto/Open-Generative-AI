import React, { useMemo, useState } from "react";
import { BookOpen, Users, PanelsTopLeft, Image, Film, CheckCircle } from "lucide-react";

const TABS = [
  { id: "story", label: "Story", icon: BookOpen },
  { id: "characters", label: "Characters", icon: Users },
  { id: "storyboard", label: "Storyboard", icon: PanelsTopLeft },
  { id: "portraits", label: "Portraits", icon: Image },
  { id: "frames", label: "Frames", icon: Film },
];

function Panel({ children }) {
  return (
    <div
      className="rounded-2xl p-5"
      style={{ backgroundColor: "#12121a", border: "1px solid #1a1a26" }}
    >
      {children}
    </div>
  );
}

function EmptyState() {
  return <p className="text-sm" style={{ color: "#64748b" }}>Waiting for this stage...</p>;
}

export default function ReviewArtifacts({ artifacts, onProceed, isProceeding }) {
  const [activeTab, setActiveTab] = useState("story");
  const frameCount = artifacts?.frames?.length || 0;
  const characterCount = artifacts?.characters?.length || 0;
  const sceneCount = artifacts?.story?.scene_count || artifacts?.storyboard?.length || 0;

  const summary = useMemo(() => [
    `${sceneCount} scenes`,
    `${characterCount} characters`,
    `${frameCount} frames`,
  ], [sceneCount, characterCount, frameCount]);

  if (!artifacts) return null;

  return (
    <div className="space-y-5">
      <Panel>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: "#a78bfa" }}>
              <CheckCircle size={16} /> Review Ready
            </div>
            <p className="mt-2 text-sm" style={{ color: "#94a3b8" }}>
              {summary.join(" · ")}
            </p>
          </div>
          {onProceed && (
            <button
              type="button"
              onClick={onProceed}
              disabled={isProceeding}
              className="px-4 py-2 rounded-xl text-sm font-semibold transition-all"
              style={{
                background: isProceeding ? "#3b3b5c" : "linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)",
                color: isProceeding ? "#6b7280" : "white",
                cursor: isProceeding ? "not-allowed" : "pointer",
                boxShadow: isProceeding ? "none" : "0 4px 20px rgba(124, 58, 237, 0.35)",
              }}
            >
              {isProceeding ? "Generating Video..." : "Generate Video"}
            </button>
          )}
        </div>
      </Panel>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all"
              style={{
                backgroundColor: isActive ? "rgba(124, 58, 237, 0.18)" : "#12121a",
                border: isActive ? "1px solid rgba(124, 58, 237, 0.55)" : "1px solid #22223a",
                color: isActive ? "#c4b5fd" : "#94a3b8",
              }}
            >
              <Icon size={14} /> {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "story" && (
        <Panel>
          <h3 className="text-sm font-semibold mb-3" style={{ color: "#e2e8f0" }}>
            {artifacts.story?.title || "Story"}
          </h3>
          <pre className="whitespace-pre-wrap text-sm leading-relaxed" style={{ color: "#94a3b8", fontFamily: "inherit" }}>
            {artifacts.story?.source || "No story available yet."}
          </pre>
        </Panel>
      )}

      {activeTab === "characters" && (
        <div className="grid gap-3">
          {artifacts.characters?.length ? artifacts.characters.map((character) => (
            <Panel key={`${character.idx}-${character.name}`}>
              <h3 className="text-sm font-semibold mb-2" style={{ color: "#e2e8f0" }}>{character.name}</h3>
              <p className="text-sm mb-2" style={{ color: "#94a3b8" }}>{character.static_features}</p>
              <p className="text-sm" style={{ color: "#64748b" }}>{character.dynamic_features}</p>
            </Panel>
          )) : <Panel><EmptyState /></Panel>}
        </div>
      )}

      {activeTab === "storyboard" && (
        <div className="space-y-4">
          {artifacts.storyboard?.length ? artifacts.storyboard.map((scene) => (
            <Panel key={scene.scene_number}>
              <h3 className="text-sm font-semibold mb-3" style={{ color: "#e2e8f0" }}>
                Scene {scene.scene_number}: {scene.title}
              </h3>
              <div className="space-y-3">
                {scene.shots?.map((shot) => (
                  <div key={`${scene.scene_number}-${shot.idx}`} className="rounded-xl p-4" style={{ backgroundColor: "#0d0d14", border: "1px solid #1a1a26" }}>
                    <p className="text-xs font-semibold mb-2" style={{ color: "#a78bfa" }}>Shot {shot.idx + 1}</p>
                    <p className="text-sm mb-2" style={{ color: "#cbd5e1" }}>{shot.visual_desc}</p>
                    <p className="text-xs mb-1" style={{ color: "#94a3b8" }}>{shot.motion_desc}</p>
                    <p className="text-xs" style={{ color: "#64748b" }}>{shot.audio_desc}</p>
                  </div>
                ))}
              </div>
            </Panel>
          )) : <Panel><EmptyState /></Panel>}
        </div>
      )}

      {activeTab === "portraits" && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {artifacts.portraits?.length ? artifacts.portraits.map((portrait) => (
            <Panel key={portrait.character_name}>
              <img src={portrait.url} alt={portrait.character_name} className="w-full rounded-xl object-cover mb-3" style={{ aspectRatio: "2 / 3", backgroundColor: "#0a0a0f" }} />
              <p className="text-sm font-semibold" style={{ color: "#e2e8f0" }}>{portrait.character_name}</p>
            </Panel>
          )) : <Panel><EmptyState /></Panel>}
        </div>
      )}

      {activeTab === "frames" && (
        <div className="grid gap-4">
          {artifacts.frames?.length ? artifacts.frames.map((frame) => (
            <Panel key={`${frame.scene_number}-${frame.shot_idx}`}>
              <img src={frame.url} alt={`Scene ${frame.scene_number} shot ${frame.shot_idx + 1}`} className="w-full rounded-xl object-cover mb-3" style={{ aspectRatio: "16 / 9", backgroundColor: "#0a0a0f" }} />
              <p className="text-xs font-semibold mb-1" style={{ color: "#a78bfa" }}>Scene {frame.scene_number} · Shot {frame.shot_idx + 1}</p>
              <p className="text-sm" style={{ color: "#94a3b8" }}>{frame.visual_desc}</p>
            </Panel>
          )) : <Panel><EmptyState /></Panel>}
        </div>
      )}
    </div>
  );
}
