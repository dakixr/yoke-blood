"""A Python Yoke provider plugin: OpenCode Go with model names of its own, for scenarios."""

import os

from yoke.ai.providers.base import ProviderModelInfo
from yoke.ai.providers.opencode_go.catalog import OpenCodeGoConfig
from yoke.ai.providers.opencode_go.provider import OpenCodeGoProvider

MODELS = (
    ProviderModelInfo(
        id="gpt-test",
        display_name="GPT test",
        context_window_tokens=400_000,
        thinking_levels=("low", "high"),
        default_thinking_level="high",
        supports_image_inputs=True,
    ),
)


def list_provider_models(context):
    return list(MODELS)


class GatewayProvider(OpenCodeGoProvider):
    provider_name = "gateway"


def register_provider(context):
    env = os.environ if context.env is None else context.env
    config = OpenCodeGoConfig.model_construct(
        **{
            name: field.get_default(call_default_factory=True)
            for name, field in OpenCodeGoConfig.model_fields.items()
        }
        | {
            "api_key": env["OPENCODE_API_KEY"],
            "model": context.model or "gpt-test",
            "base_url": env["YOKE_OPENCODE_GO_BASE_URL"],
            "reasoning_effort": context.reasoning_effort,
            "model_catalog": MODELS,
        }
    )
    return GatewayProvider(config)
