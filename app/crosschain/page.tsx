"use client"

export default function ToonSwapPage() {
  return (
      <div className="relative z-10 px-6 mt-12">
        <div className="max-w-4xl mx-auto">
          {/* Prediction Market Label */}
          <div className="flex justify-center mb-8">
            <div className="bg-[#2c3638] shadow-lg border-2 rounded-xl bg-[rgba(55,66,68,1)] w-auto border-4 border-[rgba(34,33,39,1)] px-2.5 py-2.5">
              <div className="flex items-center justify-center">
                <div className="bg-[#485355] p-1 flex items-center rounded-xl space-x-1 bg-[rgba(44,54,56,1)] px-3 border-4 border-[rgba(28,36,38,1)] py-1">
                  <h1 className="text-white text-xl font-semibold font-[family-name:var(--font-baloo-2)]">
                    CrossChain Swap{" "}
                  </h1>
                </div>
              </div>
            </div>
          </div>

          {/* Main Content Area */}
          <div className="bg-[#475355] rounded-3xl shadow-2xl min-h-[500px] border-2 mx-auto max-w-fit border-4 border-[rgba(34,33,39,1)] p-4">
            <div className="flex items-center justify-center">
              <div className="w-[500px] h-[800px] mt-3">
                <iframe
                  className="ml-1"
                  height="100%"
                  width="100%"
                  src="https://widget.rocketx.exchange/swap/ETHEREUM.ethereum/SUPRA.supra/1?rx_p=1&rx_t=dark&rx_p_c=fe7b2a&rx_k=bc22b445-d76e-430a-a98a-34934df30bc5"
                  style={{ border: "none" }}
                />
              </div>
            </div>
            <p className="mt-3 text-xs text-gray-300 text-center">
                Powered by RocketX
              </p>
          </div>
        </div>
      </div>
  )
}
