// Test giriş noktası: MultiplayerManager + THREE'yi pencereye açar
import * as THREE from "three";
import { Peer } from "peerjs";
import { netState as bundleNetState } from "./peerjs-mock.mjs";
import { MultiplayerManager, mergeIceServers } from "../src/network/MultiplayerManager.js";

// Not: mock, kaynak kodun import ettiği AYNI modül yolu üzerinden gelir;
// aksi hâlde Vite iki ayrı kopya üretir ve durum paylaşılmaz.
// Bize ait (bundle içindeki) mock durumu — test bunu kullanmalı
window.__mockNet = bundleNetState;
window.MpTest = { THREE, Manager: MultiplayerManager, Peer, mergeIceServers };
