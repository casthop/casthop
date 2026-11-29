import assert from "node:assert/strict";
import { test } from "node:test";
import { isVirtualAudioDevice } from "../src/lib/virtual-audio.ts";

test("flags virtual mics that often cause drops", () => {
  const virtual = [
    "Voicemod",
    "Voicemod Virtual Audio Device (WDM)",
    "CABLE Input (VB-Audio Virtual Cable)",
    "VB-Audio VoiceMeeter VAIO",
    "VB Audio VoiceMeeter",
    "VB-CABLE",
    "VB Cable",
    "BlackHole 2ch",
    "BlackHole 16ch",
    "Krisp Microphone",
    "Krisp",
    "NVIDIA Broadcast",
    "Microphone (NVIDIA Broadcast)",
  ];
  for (const label of virtual) {
    assert.equal(isVirtualAudioDevice(label), true, label);
  }
});

test("leaves ordinary mics and empty labels alone", () => {
  const real = [
    "",
    "   ",
    "MacBook Pro Microphone",
    "Built-in Microphone",
    "Default - Microphone (Realtek(R) Audio)",
    "USB Audio Device",
    "HDMI Cable",
    "Analog Cable",
    "Studio Display Microphone",
    "iPhone Microphone",
  ];
  for (const label of real) {
    assert.equal(isVirtualAudioDevice(label), false, label);
  }
});
