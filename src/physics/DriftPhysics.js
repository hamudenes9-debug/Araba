function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class DriftPhysics {
  constructor(trackCollider, initialSpawn) {
    this.collider = trackCollider;
    this.easyDriftAssist = true; // "drıft atmakl daha basıt olsun yanı" -> ON by default!

    this.carSpec = null;
    this.x = initialSpawn.x;
    this.y = initialSpawn.y;
    this.z = initialSpawn.z;
    this.vy = 0;
    this.heading = initialSpawn.heading;
    this.velHeading = initialSpawn.heading;
    this.speed = 0; // signed forward/total horizontal speed (m/s)
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0;

    // Visual & telemetry state
    this.slipAngle = 0;       // radians, signed (heading - velHeading)
    this.driftAngleDeg = 0;   // 0..90 degrees
    this.isDrifting = false;
    this.wheelSpin = 0;
    this.frontSteer = 0;
    this.bodyRoll = 0;
    this.bodyPitch = 0;
    this.groundNormal = { x: 0, y: 1, z: 0 };
    this.surfaceType = 0;     // 0=asphalt, 1=kerb, 2=offroad

    // Powertrain & Nitro
    this.rpm = 1000;
    this.gear = 1;
    this.nitro = 1.0;         // 0..1
    this.nitroActive = false;
    this.backfireTimer = 0;
    this.justBackfired = false;
    this.justShifted = false;

    // Drift scoring state
    this.totalScore = 0;
    this.bestCombo = 0;
    this.currentDriftScore = 0;
    this.multiplier = 1;
    this.comboTimer = 0;
    this.driftDuration = 0;
    this.lastDriftSign = 0;
    this.wallKissCooldown = 0;
    this.bannerEvent = null; // { text, color, bonus }
  }

  setCarSpec(spec) {
    this.carSpec = spec.physics;
  }

  respawn(pt) {
    const g = this.collider.sampleGround(pt.x, pt.y + 1.0, pt.z);
    this.x = pt.x;
    this.y = g.hit ? g.y : pt.y;
    this.z = pt.z;
    this.vy = 0;
    this.heading = pt.heading;
    this.velHeading = pt.heading;
    this.vx = 0;
    this.vz = 0;
    this.speed = 0;
    this.yawRate = 0;
    this.slipAngle = 0;
    this.driftAngleDeg = 0;
    this.isDrifting = false;
    this.bodyRoll = 0;
    this.bodyPitch = 0;
    this.rpm = 1050;
    this.gear = 1;
    this._bankCombo(true);
  }

  _bankCombo(cancelled = false) {
    if (!cancelled && this.currentDriftScore >= 50) {
      const gained = Math.round(this.currentDriftScore * this.multiplier);
      this.totalScore += gained;
      if (gained > this.bestCombo) {
        this.bestCombo = gained;
      }
      this.bannerEvent = {
        text: `SERİ TAMAMLANDI! +${gained.toLocaleString("tr-TR")}`,
        color: "#22c55e",
      };
    } else if (cancelled && this.currentDriftScore >= 120) {
      this.bannerEvent = {
        text: "ÇARPMA! SERİ BOZULDU",
        color: "#ef4444",
      };
    }
    this.currentDriftScore = 0;
    this.multiplier = 1;
    this.comboTimer = 0;
    this.driftDuration = 0;
    this.lastDriftSign = 0;
  }

  update(dt, input) {
    this.justBackfired = false;
    this.justShifted = false;
    this.bannerEvent = null;

    if (!this.carSpec) return;
    const spec = this.carSpec;
    const stepDt = Math.min(dt, 0.04);

    if (this.wallKissCooldown > 0) this.wallKissCooldown -= stepDt;
    if (this.backfireTimer > 0) this.backfireTimer -= stepDt;

    // Inputs: steerLeft (+1), steerRight (-1)
    const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const throttle = input.up ? 1 : 0;
    const brake = input.down ? 1 : 0;
    const handbrake = input.handbrake ? 1 : 0;

    // Nitro boost
    this.nitroActive = Boolean(input.nitro && throttle > 0 && this.nitro > 0.04);
    if (this.nitroActive) {
      this.nitro = Math.max(0, this.nitro - stepDt * 0.28);
      if (this.backfireTimer <= 0) {
        this.justBackfired = true;
        this.backfireTimer = 0.09;
      }
    } else {
      // Passive slow recharge + fast recharge when drifting
      this.nitro = Math.min(1.0, this.nitro + stepDt * (this.isDrifting ? 0.14 : 0.025));
    }

    const fwdX = Math.sin(this.heading);
    const fwdZ = Math.cos(this.heading);
    const leftX = Math.cos(this.heading);
    const leftZ = -Math.sin(this.heading);

    // Current velocity projection
    let fwdSpeed = this.vx * fwdX + this.vz * fwdZ;
    let latSpeed = this.vx * leftX + this.vz * leftZ;
    let horizSpeed = Math.hypot(this.vx, this.vz);

    // Surface grip modifier
    const offroadFactor = this.surfaceType === 2 ? 0.86 : 1.0;

    // Longitudinal acceleration / braking / reverse
    const boostMult = this.nitroActive ? 1.38 : 1.0;
    const effectiveMaxSpeed = spec.maxSpeed * (this.nitroActive ? 1.18 : 1.0) * offroadFactor;

    let accelForce = 0;
    if (throttle > 0) {
      const speedRatio = clamp(fwdSpeed / effectiveMaxSpeed, 0, 1.1);
      const torqueCurve = 1.0 - 0.55 * speedRatio * speedRatio;
      accelForce += spec.accel * boostMult * Math.max(0.22, torqueCurve);
    }

    if (brake > 0) {
      if (fwdSpeed > 1.8) {
        // Strong progressive brakes
        accelForce -= 32.0;
      } else {
        // Smooth reverse gear
        accelForce -= 15.5;
      }
    }

    if (handbrake > 0 && fwdSpeed > 0.5) {
      // Handbrake slows slightly without killing the drift momentum!
      accelForce -= 7.5;
    }

    // Apply engine thrust
    if (this.easyDriftAssist && Math.abs(this.slipAngle) > 0.16 && throttle > 0 && fwdSpeed > 4.0) {
      // Vector thrust partially along travel direction so drifts hold speed effortlessly around long bends!
      const velDirX = horizSpeed > 0.5 ? this.vx / horizSpeed : fwdX;
      const velDirZ = horizSpeed > 0.5 ? this.vz / horizSpeed : fwdZ;
      const thrustX = fwdX * 0.68 + velDirX * 0.32;
      const thrustZ = fwdZ * 0.68 + velDirZ * 0.32;
      this.vx += thrustX * accelForce * stepDt;
      this.vz += thrustZ * accelForce * stepDt;
    } else {
      this.vx += fwdX * accelForce * stepDt;
      this.vz += fwdZ * accelForce * stepDt;
    }

    // Recompute projections
    fwdSpeed = this.vx * fwdX + this.vz * fwdZ;
    latSpeed = this.vx * leftX + this.vz * leftZ;
    horizSpeed = Math.hypot(this.vx, this.vz);

    // Compute slip angle (heading relative to velocity vector when moving forward)
    if (horizSpeed > 2.2 && fwdSpeed > -1.0) {
      this.velHeading = Math.atan2(this.vx, this.vz);
      this.slipAngle = wrapAngle(this.heading - this.velHeading);
    } else {
      this.slipAngle *= Math.exp(-8.0 * stepDt);
    }

    // === EASY DRIFT & STEERING YAW DYNAMICS ===
    const reverseSign = fwdSpeed < -1.2 ? -1 : 1;
    const speedFactor = clamp(horizSpeed / 6.5, 0, 1);

    if (this.easyDriftAssist) {
      // KOLAY DRİFT ASİSTANI:
      // Closed-loop trajectory + slip-angle controller:
      // 1) Carves the velocity vector cleanly around corners at curveRate
      // 2) Locks car nose smoothly to velHeading + targetSlip so you get heroic 38°-52° drifts with ZERO spinouts!
      const wantDrift =
        horizSpeed > 7.0 &&
        fwdSpeed > 1.0 &&
        (handbrake > 0 || (Math.abs(steerInput) > 0.1 && (throttle > 0 || Math.abs(this.slipAngle) > 0.18)));

      const maxA = spec.maxDriftAngle * (handbrake > 0 ? 1.08 : 0.88);

      if (wantDrift && Math.abs(steerInput) > 0.05) {
        // Rotate velocity vector around the corner smoothly (easy tight or wide arcs!)
        const velTurnRate =
          steerInput *
          (1.22 + (handbrake > 0 ? 0.25 : 0.0)) *
          clamp(1.28 - horizSpeed / 95.0, 0.58, 1.18);

        const cosTurn = Math.cos(velTurnRate * stepDt);
        const sinTurn = Math.sin(velTurnRate * stepDt);
        // Rotate (vx, vz) in XZ plane (+velTurnRate turns left: +Z -> +X)
        const rvx = this.vx * cosTurn + this.vz * sinTurn;
        const rvz = -this.vx * sinTurn + this.vz * cosTurn;
        // Mild drift scrub unless on throttle
        const speedKeep = throttle > 0 ? 0.9985 : 0.992;
        this.vx = rvx * speedKeep;
        this.vz = rvz * speedKeep;

        this.velHeading = Math.atan2(this.vx, this.vz);
        this.slipAngle = wrapAngle(this.heading - this.velHeading);

        const speedDriftScale = clamp((horizSpeed - 5.5) / 13.0, 0.35, 1.0);
        const targetSlip = clamp(
          steerInput * maxA * speedDriftScale * spec.driftKick * 0.82,
          -maxA,
          maxA
        );
        const slipErr = targetSlip - this.slipAngle;

        // Exact closed-loop yaw rate: matches velocity curve rate + proportional slip convergence!
        const desiredYawRate = velTurnRate + slipErr * spec.transitionSnap;
        this.yawRate += (desiredYawRate - this.yawRate) * Math.min(1, stepDt * 14.0);
      } else {
        // Normal low-speed steering OR smooth self-straightening recovery when releasing steer!
        const lowTurnRate = steerInput * reverseSign * speedFactor * 2.15 * clamp(1.2 - horizSpeed / 90.0, 0.5, 1.1);
        if (horizSpeed > 0.5 && Math.abs(steerInput) > 0.05) {
          const ct = Math.cos(lowTurnRate * stepDt);
          const st = Math.sin(lowTurnRate * stepDt);
          const rvx = this.vx * ct + this.vz * st;
          const rvz = -this.vx * st + this.vz * ct;
          this.vx = rvx;
          this.vz = rvz;
        }
        const newLatSpeed = latSpeed * Math.exp(-(handbrake > 0 ? 2.2 : 8.5) * stepDt);
        if (Math.abs(steerInput) <= 0.05) {
          this.vx = fwdX * fwdSpeed + leftX * newLatSpeed;
          this.vz = fwdZ * fwdSpeed + leftZ * newLatSpeed;
        }
        if (horizSpeed > 2.2 && fwdSpeed > 0) {
          this.velHeading = Math.atan2(this.vx, this.vz);
          this.slipAngle = wrapAngle(this.heading - this.velHeading);
        }
        const selfAlign = -this.slipAngle * (handbrake > 0 ? 1.4 : spec.gripRecovery * 1.9);
        const targetYaw = lowTurnRate + selfAlign;
        this.yawRate += (targetYaw - this.yawRate) * Math.min(1, stepDt * 12.0);
      }
    } else {
      // PRO / SERBEST DRİFT MODU (Less assist, classic rear-slip physics for experienced players)
      const steerAuthority = clamp(horizSpeed / 5.5, 0, 1) * clamp(1.25 - horizSpeed / 110.0, 0.52, 1.15);
      const hbKick = handbrake > 0 ? 1.55 : 1.0;
      const counterAssist = -this.slipAngle * 1.45;
      const targetYaw = steerInput * reverseSign * steerAuthority * 2.75 * hbKick + counterAssist * 0.35;
      this.yawRate += (targetYaw - this.yawRate) * Math.min(1, stepDt * 8.5);

      const rearSlipTrigger = handbrake > 0 || (throttle > 0 && Math.abs(steerInput) > 0 && horizSpeed > 11.0);
      const latGrip = rearSlipTrigger ? (handbrake > 0 ? 1.25 : 2.1) : 6.5;
      const newLatSpeed = latSpeed * Math.exp(-latGrip * stepDt);
      this.vx = fwdX * fwdSpeed + leftX * newLatSpeed;
      this.vz = fwdZ * fwdSpeed + leftZ * newLatSpeed;
    }

    // Rolling resistance & aerodynamic drag
    const drag = this.surfaceType === 2 ? 0.42 : 0.14;
    const rollDecay = Math.exp(-drag * stepDt);
    this.vx *= rollDecay;
    this.vz *= rollDecay;
    if (throttle === 0 && brake === 0 && horizSpeed < 0.35) {
      this.vx *= 0.85;
      this.vz *= 0.85;
    }

    // Clamp max horizontal speed (including reverse cap)
    horizSpeed = Math.hypot(this.vx, this.vz);
    const maxAllowed = fwdSpeed < -1.0 ? 18.0 : effectiveMaxSpeed;
    if (horizSpeed > maxAllowed) {
      const s = maxAllowed / horizSpeed;
      this.vx *= s;
      this.vz *= s;
      horizSpeed = maxAllowed;
    }

    // Integrate heading & horizontal position
    this.heading = wrapAngle(this.heading + this.yawRate * stepDt);
    this.x += this.vx * stepDt;
    this.z += this.vz * stepDt;

    // Wall / barrier collision check
    const wallHit = this.collider.collideWalls(this.x, this.y, this.z, this.heading, 0.94);
    this.lastWallHit = wallHit;
    if (wallHit.hit) {
      this.x += wallHit.pushX;
      this.z += wallHit.pushZ;

      const vn = this.vx * wallHit.normalX + this.vz * wallHit.normalZ;
      if (vn < 0) {
        // Pure tangential barrier slide so scraping a guardrail keeps your flow smooth!
        this.vx -= wallHit.normalX * vn * 1.03;
        this.vz -= wallHit.normalZ * vn * 1.03;
        this.vx *= 0.97;
        this.vz *= 0.97;
        this.yawRate *= 0.5;

        // If front nose scraped the barrier, gently guide heading along wall tangent
        if (wallHit.isFrontHit && Math.hypot(this.vx, this.vz) > 3.0) {
          const slideHeading = Math.atan2(this.vx, this.vz);
          const hDiff = wrapAngle(slideHeading - this.heading);
          this.heading = wrapAngle(this.heading + hDiff * 0.35);
        }

        const impactSpeed = -vn;
        const headOnDot = -(fwdX * wallHit.normalX + fwdZ * wallHit.normalZ);
        if (impactSpeed > 21.0 && headOnDot > 0.72 && wallHit.isFrontHit) {
          if (this.easyDriftAssist) {
            // Forgiving in Easy Drift mode: keep combo alive with minor penalty!
            this.currentDriftScore *= 0.85;
          } else {
            this._bankCombo(true);
          }
        } else if (
          this.isDrifting &&
          wallHit.isRearHit &&
          !wallHit.isFrontHit &&
          this.wallKissCooldown <= 0 &&
          horizSpeed > 8.0
        ) {
          // Rear bumper wall kiss bonus!
          this.currentDriftScore += 500;
          this.wallKissCooldown = 2.0;
          this.bannerEvent = {
            text: "DUVAR ÖPÜCÜĞÜ! +500",
            color: "#fbbf24",
          };
        }
      }
    }

    // Ground height & slope alignment
    const g = this.collider.sampleGround(this.x, this.y, this.z);
    this.surfaceType = g.surfaceType;
    if (g.hit) {
      if (g.y >= this.y - 0.18) {
        this.y += (g.y - this.y) * Math.min(1, stepDt * 24.0);
        this.vy = 0;
      } else {
        // Gentle gravity over crests/jumps
        this.vy -= 22.0 * stepDt;
        this.y += this.vy * stepDt;
        if (this.y < g.y) {
          this.y = g.y;
          this.vy = 0;
        }
      }
      this.groundNormal.x += (g.nx - this.groundNormal.x) * Math.min(1, stepDt * 12.0);
      this.groundNormal.y += (g.ny - this.groundNormal.y) * Math.min(1, stepDt * 12.0);
      this.groundNormal.z += (g.nz - this.groundNormal.z) * Math.min(1, stepDt * 12.0);
    }

    // Recompute final telemetry
    this.speed = Math.hypot(this.vx, this.vz);
    if (this.speed > 2.0 && fwdSpeed > -0.5) {
      this.velHeading = Math.atan2(this.vx, this.vz);
      this.slipAngle = wrapAngle(this.heading - this.velHeading);
    } else {
      this.slipAngle *= 0.9;
    }

    this.driftAngleDeg = Math.min(89, Math.abs((this.slipAngle * 180) / Math.PI));
    const speedKmh = this.speed * 3.6;
    this.isDrifting = speedKmh > 24 && this.driftAngleDeg > 11.5 && fwdSpeed > 1.0;

    // Wheel spin & realistic counter-steering front wheel angle
    const wheelDir = fwdSpeed >= -0.2 ? 1 : -1;
    const burnoutSpin = throttle > 0 && (this.isDrifting || handbrake > 0) ? 14.0 : 0.0;
    this.wheelSpin += (this.speed * wheelDir * 3.25 + burnoutSpin) * stepDt;

    const targetFrontSteer = this.isDrifting
      ? clamp(-this.slipAngle * 0.78 + steerInput * 0.28, -0.68, 0.68)
      : steerInput * 0.52;
    this.frontSteer += (targetFrontSteer - this.frontSteer) * Math.min(1, stepDt * 14.0);

    // Dynamic chassis suspension roll & pitch
    const targetRoll = clamp(Math.sin(this.slipAngle) * 0.055 - steerInput * 0.025, -0.075, 0.075);
    const targetPitch = clamp((brake * 0.032) - (throttle * (this.nitroActive ? 0.032 : 0.02)), -0.04, 0.04);
    this.bodyRoll += (targetRoll - this.bodyRoll) * Math.min(1, stepDt * 9.0);
    this.bodyPitch += (targetPitch - this.bodyPitch) * Math.min(1, stepDt * 9.0);

    // Automatic 6-speed gearbox & RPM simulation
    this._updateGearbox(stepDt, speedKmh, throttle, handbrake);

    // Drift scoring & multiplier logic
    this._updateDriftScore(stepDt, speedKmh);
  }

  _updateGearbox(dt, speedKmh, throttle, handbrake) {
    const gearTopKmh = [0, 52, 92, 134, 176, 218, 268];
    let targetGear = 1;
    for (let g = 1; g <= 6; g++) {
      targetGear = g;
      if (speedKmh < gearTopKmh[g] * 0.9) break;
    }
    if (targetGear !== this.gear) {
      if (targetGear > this.gear && throttle > 0) {
        this.justShifted = true;
        this.justBackfired = true;
      }
      this.gear = targetGear;
    }

    const lowKmh = gearTopKmh[this.gear - 1] * 0.65;
    const highKmh = gearTopKmh[this.gear];
    const ratio = clamp((speedKmh - lowKmh) / Math.max(15, highKmh - lowKmh), 0, 1);
    let targetRpm = 1100 + ratio * 6400;
    if (this.isDrifting && throttle > 0) {
      // High screaming RPM while spinning rear tires in a drift!
      targetRpm = Math.max(targetRpm, 5800 + Math.sin(performance.now() * 0.035) * 420);
    } else if (handbrake > 0 && throttle > 0) {
      targetRpm = 7200;
    }
    this.rpm += (clamp(targetRpm, 950, 7950) - this.rpm) * Math.min(1, dt * 12.0);
  }

  _updateDriftScore(dt, speedKmh) {
    if (this.isDrifting) {
      this.comboTimer = 1.45; // Grace window to link corners!
      this.driftDuration += dt;

      const curSign = this.slipAngle >= 0 ? 1 : -1;
      if (this.driftAngleDeg > 15) {
        if (this.lastDriftSign !== 0 && curSign !== this.lastDriftSign) {
          // Manji / Drift Transition bonus!
          this.multiplier = Math.min(10, this.multiplier + 1);
          this.currentDriftScore += 250;
          this.justBackfired = true;
          this.bannerEvent = {
            text: `GEÇİŞ KOMBOSU! x${this.multiplier}`,
            color: "#38bdf8",
          };
        }
        this.lastDriftSign = curSign;
      }

      // Time-based multiplier progression
      const timeTier = 1 + Math.floor(this.driftDuration / 3.2);
      if (timeTier > this.multiplier && this.multiplier < 10) {
        this.multiplier = Math.min(10, timeTier);
      }

      const angleFactor = Math.pow(this.driftAngleDeg / 25.0, 1.25);
      const speedFactor = clamp(speedKmh / 65.0, 0.4, 2.4);
      this.currentDriftScore += dt * 340 * angleFactor * speedFactor;

      if (!this.bannerEvent && this.driftAngleDeg > 43 && Math.random() < dt * 0.8) {
        this.bannerEvent = {
          text: "EFSANE AÇI! 🔥",
          color: "#f97316",
        };
      }
    } else if (this.currentDriftScore > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this._bankCombo(false);
      }
    }
  }
}
