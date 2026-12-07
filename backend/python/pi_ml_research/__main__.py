"""Entry point for `python -m pi_ml_research` and the frozen backend binary (`pi-ml-research-backend serve|mcp|...`)."""
import multiprocessing

from pi_ml_research.cli import app

if __name__ == "__main__":
    multiprocessing.freeze_support()
    app()
