// The published signer vectors (signer/vectors.json) must match the Solidity verifier byte for byte.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { vectors } = require("../../signer/vectors.json");

describe("Signer test vectors vs WOTSPlus.sol", function () {
  let h;
  before(async () => { h = await (await ethers.getContractFactory("contracts/mocks/MockAccount.sol:WOTSHarness")).deploy(); });
  for (const v of vectors) {
    it(v.name, async () => {
      // WOTSPlus.tweak = keccak256(abi.encodePacked(uint256 chainId, address verifier, address account, uint256 keyIndex))
      expect(ethers.solidityPackedKeccak256(["uint256", "address", "address", "uint256"], [v.chainId, v.verifier, v.account, v.keyIndex])).to.equal(v.tweak);
      expect((await h.digits(v.message)).map(Number)).to.deep.equal(v.digits);
      expect(await h.recover(v.tweak, v.message, v.signature)).to.equal(v.pkHash);
      const [ok] = await h.verifyGas(v.tweak, v.message, v.signature, v.pkHash);
      expect(ok).to.equal(true);
    });
  }
});
