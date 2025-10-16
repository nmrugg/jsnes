/// https://lmarena.ai/c/0199ea98-ed83-746b-bfc3-80bfc2200cfb
var VGMLogger = function(papu) {
  this.papu = papu;
  this.recording = false;
  this.commands = [];
  this.waitSamples = 0;
  this.totalSamples = 0;
  this.loopOffset = null;
  this.loopSamples = 0;
  
  // DMC memory tracking - support full $8000-$FFFF range
  this.dmcMemory = new Uint8Array(0x8000); // $8000-$FFFF mapped to 0x0000-0x7FFF
  this.dmcMemoryUsed = new Set();
  
  // Timing
  this.cpuClock = 1789773;
  this.vgmRate = 44100;
  this.cycleAccumulator = 0;
  this.cyclesPerSample = this.cpuClock / this.vgmRate;
};

VGMLogger.prototype = {
  startRecording: function() {
    this.recording = true;
    this.commands = [];
    this.waitSamples = 0;
    this.totalSamples = 0;
    this.loopOffset = null;
    this.loopSamples = 0;
    this.dmcMemory = new Uint8Array(0x8000);
    this.dmcMemoryUsed = new Set();
    this.cycleAccumulator = 0;
    console.log('VGM recording started');
  },
  
  stopRecording: function() {
    this.recording = false;
    console.log('VGM recording stopped');
  },
  
  setLoopPoint: function() {
    if (!this.recording) return;
    
    // Flush any pending wait
    if (this.waitSamples > 0) {
      this.flushWait();
    }
    
    this.loopOffset = this.commands.length;
    this.loopSamples = this.totalSamples;
    console.log('Loop point set at offset', this.loopOffset, 'samples', this.loopSamples);
  },
  
  addCycles: function(cycles) {
    if (!this.recording) return;
    
    this.cycleAccumulator += cycles;
    var samples = Math.floor(this.cycleAccumulator / this.cyclesPerSample);
    
    if (samples > 0) {
      this.waitSamples += samples;
      this.totalSamples += samples;
      this.cycleAccumulator -= samples * this.cyclesPerSample;
    }
  },
  
  logRegisterWrite: function(address, value) {
    if (!this.recording) return;
    
    var reg = this.convertAddress(address);
    if (reg === null) return;
    
    // Flush pending wait before command
    if (this.waitSamples > 0) {
      this.flushWait();
    }
    
    // Write command: 0xB4 aa dd (NES APU write)
    this.commands.push(0xB4, reg, value & 0xFF);
  },
  
  logDmcRead: function(address, value) {
    if (!this.recording) return;
    //console.log('DMC Read:', address.toString(16), '=', value.toString(16));
    if (address >= 0x8000 && address <= 0xFFFF) {
      var offset = address - 0x8000;
      this.dmcMemory[offset] = value;
      this.dmcMemoryUsed.add(offset);
    }
  },
  
  convertAddress: function(address) {
    // VGM NES APU register mapping:
    // 00-1F -> 4000-401F
    // 20-3E -> 4080-409E  
    // 3F -> 4023
    // 40-7F -> 4040-407F
    
    if (address >= 0x4000 && address <= 0x4013) {
      return address - 0x4000; // 00-13
    } else if (address === 0x4015) {
      return 0x15;
    } else if (address === 0x4017) {
      return 0x17;
    }
    
    return null;
  },
  
  flushWait: function() {
    var samples = this.waitSamples;
    
    while (samples > 0) {
      if (samples === 735) {
        // 0x62 = wait 735 samples (60Hz)
        this.commands.push(0x62);
        samples = 0;
      } else if (samples === 882) {
        // 0x63 = wait 882 samples (50Hz)
        this.commands.push(0x63);
        samples = 0;
      } else if (samples >= 1 && samples <= 16) {
        // 0x7n = wait n+1 samples
        this.commands.push(0x70 + (samples - 1));
        samples = 0;
      } else if (samples <= 65535) {
        // 0x61 nn nn = wait n samples
        this.commands.push(0x61, samples & 0xFF, (samples >> 8) & 0xFF);
        samples = 0;
      } else {
        // Wait max and continue
        this.commands.push(0x61, 0xFF, 0xFF);
        samples -= 65535;
      }
    }
    
    this.waitSamples = 0;
  },
  
  generateVGM: function() {
    if (!this.recording && this.commands.length === 0) {
      console.error('No VGM data to generate');
      return null;
    }
    
    // Flush final wait
    if (this.waitSamples > 0) {
      this.flushWait();
    }
    
    // Add end command
    this.commands.push(0x66);
    
    // Build data blocks for DMC memory
    var dataBlocks = this.buildDmcDataBlocks();
    
    // Calculate sizes
    var headerSize = 0x100;
    var dataBlockSize = dataBlocks.length;
    var commandSize = this.commands.length;
    var totalSize = headerSize + dataBlockSize + commandSize;
    
    // Create VGM file
    var vgm = new Uint8Array(totalSize);
    
    // Write header
    this.writeHeader(vgm, dataBlockSize, commandSize);
    
    // Write data blocks
    if (dataBlockSize > 0) {
      vgm.set(dataBlocks, headerSize);
    }
    
    // Write commands
    vgm.set(new Uint8Array(this.commands), headerSize + dataBlockSize);
    
    console.log('VGM generated:', totalSize, 'bytes');
    return vgm;
  },
  
  buildDmcDataBlocks: function() {
    if (this.dmcMemoryUsed.size === 0) {
      console.log('No DMC memory used');
      return new Uint8Array(0);
    }
    
    var usedAddresses = Array.from(this.dmcMemoryUsed).sort(function(a, b) { return a - b; });
    console.log('DMC memory used:', this.dmcMemoryUsed.size, 'bytes');
    console.log('Address range:', 
      '0x' + (usedAddresses[0] + 0x8000).toString(16).toUpperCase(), 
      'to', 
      '0x' + (usedAddresses[usedAddresses.length-1] + 0x8000).toString(16).toUpperCase());
    
    // Find contiguous regions
    var regions = [];
    var start = usedAddresses[0];
    var end = usedAddresses[0];
    var i;
    
    for (i = 1; i < usedAddresses.length; i++) {
      if (usedAddresses[i] === end + 1) {
        end = usedAddresses[i];
      } else {
        regions.push({ start: start, end: end });
        start = usedAddresses[i];
        end = usedAddresses[i];
      }
    }
    regions.push({ start: start, end: end });
    
    console.log('Found', regions.length, 'contiguous regions:');
    for (i = 0; i < regions.length; i++) {
      var r = regions[i];
      console.log('  Region', i, ': 0x' + (r.start + 0x8000).toString(16).toUpperCase(), 
        'to 0x' + (r.end + 0x8000).toString(16).toUpperCase(),
        '(' + (r.end - r.start + 1), 'bytes)');
    }
    
    // Build data blocks
    var blocks = [];
    
    for (i = 0; i < regions.length; i++) {
      var region = regions[i];
      var size = region.end - region.start + 1;
      var realAddress = region.start + 0x8000;
      
      console.log('Creating data block for address 0x' + realAddress.toString(16).toUpperCase());
      
      // Data block format: 0x67 0x66 tt ss ss ss ss (address) (data)
      blocks.push(0x67); // Data block command
      blocks.push(0x66); // Compatibility command
      blocks.push(0xC2); // Type: NES APU RAM write
      
      // Size (4 bytes, little endian) - size of data + 2 bytes for address
      var blockDataSize = size + 2;
      blocks.push(blockDataSize & 0xFF);
      blocks.push((blockDataSize >> 8) & 0xFF);
      blocks.push((blockDataSize >> 16) & 0xFF);
      blocks.push((blockDataSize >> 24) & 0xFF);
      
      // Start address (2 bytes, little endian)
      blocks.push(realAddress & 0xFF);
      blocks.push((realAddress >> 8) & 0xFF);
      
      console.log('  Block size:', blockDataSize, 'Address:', '0x' + realAddress.toString(16), 
        'Data bytes:', size);
      
      // Data
      for (var j = region.start; j <= region.end; j++) {
        blocks.push(this.dmcMemory[j]);
      }
    }
    
    console.log('Total data block size:', blocks.length, 'bytes');
    return new Uint8Array(blocks);
  },
  
  writeHeader: function(buffer, dataBlockSize, commandSize) {
    // Clear header
    for (var i = 0; i < 0x100; i++) {
      buffer[i] = 0;
    }
    
    // VGM signature
    buffer[0x00] = 0x56; // 'V'
    buffer[0x01] = 0x67; // 'g'
    buffer[0x02] = 0x6D; // 'm'
    buffer[0x03] = 0x20; // ' '
    
    // EOF offset (file length - 4)
    var eofOffset = 0x100 + dataBlockSize + commandSize - 4;
    this.writeUint32(buffer, 0x04, eofOffset);
    
    // Version 1.71
    this.writeUint32(buffer, 0x08, 0x171);
    
    // Total samples
    this.writeUint32(buffer, 0x18, this.totalSamples);
    
    // Loop offset and samples
    if (this.loopOffset !== null) {
      // Loop offset is relative to 0x1C and should account for data blocks
      var loopByteOffset = 0x100 + dataBlockSize + this.loopOffset;
      this.writeUint32(buffer, 0x1C, loopByteOffset - 0x1C);
      this.writeUint32(buffer, 0x20, this.totalSamples - this.loopSamples);
    }
    
    // Rate (60 for NTSC)
    this.writeUint32(buffer, 0x24, 60);
    
    // VGM data offset (relative to 0x34)
    // This should point to where VGM data starts (where data blocks are)
    var vgmDataOffset = 0x100 - 0x34; // = 0xCC
    this.writeUint32(buffer, 0x34, vgmDataOffset);
    
    // NES APU clock
    this.writeUint32(buffer, 0x84, this.cpuClock);
  },
  
  writeUint32: function(buffer, offset, value) {
    buffer[offset] = value & 0xFF;
    buffer[offset + 1] = (value >> 8) & 0xFF;
    buffer[offset + 2] = (value >> 16) & 0xFF;
    buffer[offset + 3] = (value >> 24) & 0xFF;
  },
  
  saveToFile: function(filename) {
    var vgm = this.generateVGM();
    if (!vgm) return;
    
    filename = filename || 'recording.vgm';
    
    if (typeof global !== "undefined" && Object.prototype.toString.call(global.process) === "[object process]") {
      var fs = require('fs');
      fs.writeFileSync(filename, Buffer.from(vgm));
      console.log('VGM saved to', filename);
    } else {
      var blob = new Blob([vgm], { type: 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      console.log('VGM download started:', filename);
    }
  }
};

module.exports = VGMLogger;
